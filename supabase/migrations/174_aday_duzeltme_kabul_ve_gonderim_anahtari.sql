-- ============================================================
-- 174 — Aday düzeltmesi: kabul, mükerrer kapatma ve gönderim anahtarı
-- ============================================================
-- QA 2026-12-03 operatör talimatı:
--   1. Öğretmen önerisi operatör tarafından NORMAL panel yolundan kabul
--      edilebilir. Kabul; isteğin bağlı olduğu içerik sürümü DEĞİŞMEMİŞSE
--      yalnız çözüm gerekçesindeki tek bir özgün ifadeyi önerilen ifadeyle
--      değiştirir. Nihai soru onayı veya kasa aktarımı DEĞİLDİR.
--   2. Aynı gönderimin gecikmiş tekrarı, ilk istek yanıtlanmış olsa da
--      mevcut isteğe döner (submission_key). Operatör bilinçli olarak yeni
--      bir tur açmak için yeni gönderim anahtarı üretir.
--   3. Yanıt gelmemiş mükerrer/iptal istekleri gerekçeli olarak kapatılır;
--      answered/accepted istek kapatılamaz.
--
-- Yürütme: YALNIZ QA akrev yığını. Ana stack'e operatör izni olmadan
-- uygulanmaz. RLS gevşetilmez; tüm yazmalar SECURITY DEFINER RPC'lerden.
-- ============================================================

-- ------------------------------------------------------------
-- 1) Şema: gönderim anahtarı, kabul ve kapatma alanları
-- ------------------------------------------------------------
ALTER TABLE public.candidate_correction_requests
  ADD COLUMN IF NOT EXISTS submission_key text,
  ADD COLUMN IF NOT EXISTS accepted_at timestamptz,
  ADD COLUMN IF NOT EXISTS accepted_by uuid,
  ADD COLUMN IF NOT EXISTS applied_content_version text,
  ADD COLUMN IF NOT EXISTS applied_original_phrase text,
  ADD COLUMN IF NOT EXISTS applied_proposed_phrase text,
  ADD COLUMN IF NOT EXISTS closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS closed_by uuid,
  ADD COLUMN IF NOT EXISTS closed_reason text;

-- Eski satırlar için deterministik anahtar; yeni gönderimler UUID anahtar taşır.
UPDATE public.candidate_correction_requests
   SET submission_key = 'legacy:' || id::text
 WHERE submission_key IS NULL;

ALTER TABLE public.candidate_correction_requests
  ALTER COLUMN submission_key SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS candidate_correction_submission_key_idx
  ON public.candidate_correction_requests (staging_question_id, submission_key);

-- Eski kontrol kısıtlarını (isimli/isimsiz) kaldırıp tek sözleşmeyle yeniden
-- kur. Böylece 173 dosyalarının farklı sıralarda uygulanması durumunda da
-- accepted/closed_duplicate durumları güvenli biçimde kabul edilir.
DO $do$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.candidate_correction_requests'::regclass
       AND contype = 'c'
  LOOP
    EXECUTE format(
      'ALTER TABLE public.candidate_correction_requests DROP CONSTRAINT %I',
      r.conname
    );
  END LOOP;
END;
$do$;

ALTER TABLE public.candidate_correction_requests
  ADD CONSTRAINT candidate_correction_status_check
    CHECK (status IN (
      'recorded', 'dispatched', 'answered', 'accepted', 'closed_duplicate'
    )),
  ADD CONSTRAINT candidate_correction_note_check
    CHECK (length(btrim(note)) >= 5 AND length(note) <= 2000),
  ADD CONSTRAINT candidate_correction_dispatch_check
    CHECK (
      status <> 'dispatched'
      OR coalesce(ceo_dispatch_ref ->> 'task_id', '') <> ''
    ),
  ADD CONSTRAINT candidate_correction_answered_check
    CHECK (
      (status IN ('answered', 'accepted') AND teacher_response IS NOT NULL)
      OR status NOT IN ('answered', 'accepted')
    ),
  ADD CONSTRAINT candidate_correction_accepted_check
    CHECK (
      status <> 'accepted'
      OR (
        accepted_at IS NOT NULL
        AND applied_content_version IS NOT NULL
        AND btrim(coalesce(applied_original_phrase, '')) <> ''
        AND btrim(coalesce(applied_proposed_phrase, '')) <> ''
      )
    ),
  ADD CONSTRAINT candidate_correction_closed_check
    CHECK (
      status <> 'closed_duplicate'
      OR (
        closed_at IS NOT NULL
        AND length(btrim(coalesce(closed_reason, ''))) >= 5
      )
    );

COMMENT ON COLUMN public.candidate_correction_requests.submission_key IS
  'Aynı form gönderiminin gecikmiş tekrarını mevcut isteğe bağlayan idempotency anahtarı. Yeni tur = yeni anahtar.';
COMMENT ON COLUMN public.candidate_correction_requests.applied_content_version IS
  'Kabul sonrası içerik sürümü; öneri bu sürüme uygulandı.';
COMMENT ON COLUMN public.candidate_correction_requests.closed_reason IS
  'Yanıt gelmemiş mükerrer/iptal isteğin operatör kapatma gerekçesi.';

-- ------------------------------------------------------------
-- 2) İstek kaydetme: gönderim anahtarı + tek açık istek
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.admin_record_candidate_correction_request(uuid, text);

CREATE OR REPLACE FUNCTION public.admin_record_candidate_correction_request(
  p_staging_question_id uuid,
  p_note text,
  p_submission_key text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
  v_staging public.ai_question_staging%rowtype;
  v_existing public.candidate_correction_requests%rowtype;
  v_row public.candidate_correction_requests%rowtype;
  v_content_version text;
  v_request_id uuid;
  v_card_ref text;
  v_note text := btrim(coalesce(p_note, ''));
  v_submission_key text := btrim(coalesce(p_submission_key, ''));
begin
  -- Yetki (fail-closed): service_role VEYA operatör izinleri.
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT (
       private.current_user_has_admin_permission('ai.manage')
       OR private.current_user_has_admin_permission('questions.approve')
     )
  THEN
    RAISE EXCEPTION 'yetki_yetersiz';
  END IF;

  IF length(v_note) < 5 THEN
    RAISE EXCEPTION 'duzeltme_notu_cok_kisa';
  END IF;
  IF length(v_note) > 2000 THEN
    RAISE EXCEPTION 'duzeltme_notu_uzun';
  END IF;

  -- Gönderim anahtarı: istemci UUID üretir; eski kayıtlar "legacy:<uuid>".
  IF v_submission_key !~ '^[A-Za-z0-9:_-]{8,128}$' THEN
    RAISE EXCEPTION 'gecersiz_gonderim_anahtari';
  END IF;

  SELECT * INTO v_staging
  FROM public.ai_question_staging
  WHERE id = p_staging_question_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'aday_bulunamadi';
  END IF;

  -- Kapalı karar zinciri: reddedilen/yerleşen aday için istek açılmaz.
  IF v_staging.staging_status IN ('rejected', 'promoted') THEN
    RAISE EXCEPTION 'aday_karari_kapanmis';
  END IF;

  -- İçerik sürümü (yalnız OK): gövde + şıklar + cevap + çözüm.
  SELECT left(encode(extensions.digest(
    coalesce(v_staging.question_text, '') || '|' ||
    coalesce(v_staging.option_a, '') || '|' ||
    coalesce(v_staging.option_b, '') || '|' ||
    coalesce(v_staging.option_c, '') || '|' ||
    coalesce(v_staging.option_d, '') || '|' ||
    coalesce(v_staging.option_e, '') || '|' ||
    coalesce(v_staging.proposed_correct_answer, '') || '|' ||
    coalesce(v_staging.metadata ->> 'solution', ''),
    'sha256'), 'hex'), 16)
  INTO v_content_version;

  v_request_id := nullif(v_staging.metadata ->> 'generation_request_id', '')::uuid;

  -- Bağlı CEO kartı (170 metadata'sı) panel RLS'inden okunamaz; SECURITY
  -- DEFINER RPC burada taşır (yalnız gösterim/yönlendirme hedefi).
  SELECT nullif(q.metadata ->> 'ceo_task_id', '')
  INTO v_card_ref
  FROM public.question_generation_requests q
  WHERE q.id = v_request_id;

  -- (A) AYNI GÖNDERİM: yanıtlanmış/kabul edilmiş olsa bile mevcut isteğe dön.
  -- Gecikmiş tekrar burada durur; yeni satır/görev üretilmez.
  SELECT * INTO v_existing
  FROM public.candidate_correction_requests
  WHERE staging_question_id = p_staging_question_id
    AND submission_key = v_submission_key
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    IF (coalesce(v_existing.ceo_card_task_id, '') = ''
        OR v_existing.ceo_card_task_id <> coalesce(v_card_ref, v_existing.ceo_card_task_id))
       AND v_card_ref IS NOT NULL
    THEN
      UPDATE public.candidate_correction_requests
         SET ceo_card_task_id = v_card_ref
       WHERE id = v_existing.id
       RETURNING * INTO v_existing;
    END IF;

    RETURN jsonb_build_object(
      'ok', true,
      'already', true,
      'repeat_of_submission', true,
      'request_id', v_existing.id,
      'status', v_existing.status,
      'content_version', v_existing.content_version,
      'note', v_existing.note,
      'generation_request_id', v_existing.generation_request_id,
      'ceo_card_task_id', coalesce(v_existing.ceo_card_task_id, v_card_ref),
      'ceo_card_ref', coalesce(v_card_ref, v_existing.ceo_card_task_id),
      'ceo_dispatch_ref', v_existing.ceo_dispatch_ref,
      'ceo_reason', v_existing.ceo_reason
    );
  END IF;

  -- (B) Farklı anahtar ama açık istek: tek açık istek sözleşmesi.
  SELECT * INTO v_existing
  FROM public.candidate_correction_requests
  WHERE staging_question_id = p_staging_question_id
    AND status IN ('recorded', 'dispatched')
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    IF (coalesce(v_existing.ceo_card_task_id, '') = ''
        OR v_existing.ceo_card_task_id <> coalesce(v_card_ref, v_existing.ceo_card_task_id))
       AND v_card_ref IS NOT NULL
    THEN
      UPDATE public.candidate_correction_requests
         SET ceo_card_task_id = v_card_ref
       WHERE id = v_existing.id
       RETURNING * INTO v_existing;
    END IF;

    RETURN jsonb_build_object(
      'ok', true,
      'already', true,
      'repeat_of_submission', false,
      'request_id', v_existing.id,
      'status', v_existing.status,
      'content_version', v_existing.content_version,
      'note', v_existing.note,
      'generation_request_id', v_existing.generation_request_id,
      'ceo_card_task_id', coalesce(v_existing.ceo_card_task_id, v_card_ref),
      'ceo_card_ref', coalesce(v_card_ref, v_existing.ceo_card_task_id),
      'ceo_dispatch_ref', v_existing.ceo_dispatch_ref,
      'ceo_reason', v_existing.ceo_reason
    );
  END IF;

  -- (C) Bilinçli yeni tur: yanıtlanmış/kabul edilmiş eski tur engel değildir.
  INSERT INTO public.candidate_correction_requests (
    staging_question_id,
    generation_request_id,
    content_version,
    note,
    requested_by,
    submission_key,
    status
  ) VALUES (
    p_staging_question_id,
    v_request_id,
    v_content_version,
    v_note,
    auth.uid(),
    v_submission_key,
    'recorded'
  )
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'ok', true,
    'already', false,
    'repeat_of_submission', false,
    'request_id', v_row.id,
    'status', v_row.status,
    'content_version', v_row.content_version,
    'note', v_row.note,
    'generation_request_id', v_row.generation_request_id,
    'ceo_card_task_id', v_card_ref,
    'ceo_card_ref', v_card_ref
  );
end;
$function$;

-- ------------------------------------------------------------
-- 3) Öğretmen yanıtı: answered/accepted üzerine yazma yok
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_record_correction_teacher_response(
  p_request_id uuid,
  p_original_phrase text,
  p_proposed_phrase text,
  p_teacher_note text,
  p_task_id text,
  p_answered_by text,
  p_source text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
  v_row public.candidate_correction_requests%rowtype;
begin
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT private.current_user_has_admin_permission('ai.manage')
  THEN
    RAISE EXCEPTION 'yetki_yetersiz';
  END IF;

  IF btrim(coalesce(p_proposed_phrase, '')) = '' THEN
    RAISE EXCEPTION 'onerilen_ifade_bos_olamaz';
  END IF;

  SELECT * INTO v_row
  FROM public.candidate_correction_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'duzeltme_istegi_bulunamadi';
  END IF;

  -- Yanıt/kabul edilmiş kayda ikinci yazma yok (kabul geri alınmaz).
  IF v_row.status IN ('answered', 'accepted') THEN
    RETURN jsonb_build_object(
      'ok', true, 'already', true,
      'request_id', v_row.id,
      'status', v_row.status,
      'teacher_response', v_row.teacher_response
    );
  END IF;

  IF v_row.status NOT IN ('recorded', 'dispatched') THEN
    RAISE EXCEPTION 'duzeltme_istegi_kapali';
  END IF;

  UPDATE public.candidate_correction_requests
  SET status = 'answered',
      teacher_response = jsonb_build_object(
        'original_phrase', coalesce(p_original_phrase, ''),
        'proposed_phrase', btrim(p_proposed_phrase),
        'teacher_note', coalesce(btrim(p_teacher_note), ''),
        'task_id', coalesce(btrim(p_task_id), ''),
        'answered_by', coalesce(btrim(p_answered_by), 'bilinmiyor'),
        'source', coalesce(nullif(btrim(p_source), ''), 'ceo'),
        'answered_at', now()
      )
  WHERE id = p_request_id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'ok', true, 'already', false,
    'request_id', v_row.id,
    'status', v_row.status,
    'teacher_response', v_row.teacher_response
  );
end;
$function$;

-- ------------------------------------------------------------
-- 4) Kabul: sürüm eşleşirse yalnız çözüm gerekçesindeki tek ifadeyi uygula
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_accept_candidate_correction(
  p_request_id uuid,
  p_expected_content_version text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
  v_req public.candidate_correction_requests%rowtype;
  v_staging public.ai_question_staging%rowtype;
  v_current_version text;
  v_new_version text;
  v_original text;
  v_proposed text;
  v_justification text;
  v_new_justification text;
  v_count integer;
begin
  -- Normal soru içerik düzenleme yetkisi (089 ile aynı): questions.edit.
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT private.current_user_has_admin_permission('questions.edit')
  THEN
    RAISE EXCEPTION 'yetki_yetersiz';
  END IF;

  SELECT * INTO v_req
  FROM public.candidate_correction_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'duzeltme_istegi_bulunamadi';
  END IF;

  SELECT * INTO v_staging
  FROM public.ai_question_staging
  WHERE id = v_req.staging_question_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'aday_bulunamadi';
  END IF;

  v_justification := v_staging.metadata #>> '{solution,correctAnswerJustification}';
  IF v_justification IS NULL THEN
    RAISE EXCEPTION 'gerekce_alani_bulunamadi';
  END IF;

  -- Aynı kabul tekrarı: yeni yazma yok.
  IF v_req.status = 'accepted' THEN
    RETURN jsonb_build_object(
      'ok', true,
      'already', true,
      'request_id', v_req.id,
      'status', v_req.status,
      'applied_content_version', v_req.applied_content_version,
      'applied_original_phrase', v_req.applied_original_phrase,
      'applied_proposed_phrase', v_req.applied_proposed_phrase,
      'accepted_at', v_req.accepted_at,
      'current_text', v_justification
    );
  END IF;

  IF v_req.status <> 'answered' THEN
    RAISE EXCEPTION 'duzeltme_istegi_yanitlanmadi';
  END IF;

  IF coalesce(v_req.teacher_response ->> 'task_id', '') = '' THEN
    RAISE EXCEPTION 'ogretmen_gorevi_yok';
  END IF;

  v_original := btrim(coalesce(v_req.teacher_response ->> 'original_phrase', ''));
  v_proposed := btrim(coalesce(v_req.teacher_response ->> 'proposed_phrase', ''));
  IF v_original = '' THEN
    RAISE EXCEPTION 'ozgun_ifade_bos_olamaz';
  END IF;
  IF v_proposed = '' THEN
    RAISE EXCEPTION 'onerilen_ifade_bos_olamaz';
  END IF;
  IF v_original = v_proposed THEN
    RAISE EXCEPTION 'onerilen_ifade_ayni';
  END IF;

  -- İçerik sürümü: istek anındaki sürüm ile güncel sürüm aynı olmalı.
  SELECT left(encode(extensions.digest(
    coalesce(v_staging.question_text, '') || '|' ||
    coalesce(v_staging.option_a, '') || '|' ||
    coalesce(v_staging.option_b, '') || '|' ||
    coalesce(v_staging.option_c, '') || '|' ||
    coalesce(v_staging.option_d, '') || '|' ||
    coalesce(v_staging.option_e, '') || '|' ||
    coalesce(v_staging.proposed_correct_answer, '') || '|' ||
    coalesce(v_staging.metadata ->> 'solution', ''),
    'sha256'), 'hex'), 16)
  INTO v_current_version;

  IF coalesce(btrim(p_expected_content_version), '') <> v_req.content_version
     OR v_req.content_version <> v_current_version
  THEN
    RAISE EXCEPTION 'icerik_surumu_degisti';
  END IF;

  -- Yalnız TEK eşleşme güvenli biçimde değiştirilir.
  v_count := (
    length(v_justification) - length(replace(v_justification, v_original, ''))
  ) / length(v_original);
  IF v_count = 0 THEN
    RAISE EXCEPTION 'ozgun_ifade_bulunamadi';
  END IF;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'ozgun_ifade_tek_degil';
  END IF;

  v_new_justification := replace(v_justification, v_original, v_proposed);

  UPDATE public.ai_question_staging
     SET metadata = jsonb_set(
           v_staging.metadata,
           '{solution,correctAnswerJustification}',
           to_jsonb(v_new_justification),
           false
         )
   WHERE id = v_staging.id
   RETURNING * INTO v_staging;

  -- Yeni sürüm: aynı sözleşmeyle güncel satırdan hesaplanır.
  SELECT left(encode(extensions.digest(
    coalesce(v_staging.question_text, '') || '|' ||
    coalesce(v_staging.option_a, '') || '|' ||
    coalesce(v_staging.option_b, '') || '|' ||
    coalesce(v_staging.option_c, '') || '|' ||
    coalesce(v_staging.option_d, '') || '|' ||
    coalesce(v_staging.option_e, '') || '|' ||
    coalesce(v_staging.proposed_correct_answer, '') || '|' ||
    coalesce(v_staging.metadata ->> 'solution', ''),
    'sha256'), 'hex'), 16)
  INTO v_new_version;

  IF v_new_version = v_current_version THEN
    RAISE EXCEPTION 'icerik_surumu_degismedi';
  END IF;

  UPDATE public.candidate_correction_requests
     SET status = 'accepted',
         accepted_at = now(),
         accepted_by = auth.uid(),
         applied_content_version = v_new_version,
         applied_original_phrase = v_original,
         applied_proposed_phrase = v_proposed
   WHERE id = v_req.id
   RETURNING * INTO v_req;

  INSERT INTO public.admin_audit_log (
    actor_user_id, action_code, entity_type, entity_id, before_data, after_data
  ) VALUES (
    auth.uid(),
    'candidate_correction.accept',
    'ai_question_staging',
    v_staging.id,
    jsonb_build_object(
      'correction_request_id', v_req.id,
      'content_version', v_current_version,
      'correct_answer_justification', v_justification,
      'teacher_task_id', v_req.teacher_response ->> 'task_id'
    ),
    jsonb_build_object(
      'correction_request_id', v_req.id,
      'content_version', v_new_version,
      'correct_answer_justification', v_new_justification,
      'applied_original_phrase', v_original,
      'applied_proposed_phrase', v_proposed
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'already', false,
    'request_id', v_req.id,
    'status', v_req.status,
    'previous_content_version', v_current_version,
    'applied_content_version', v_new_version,
    'applied_original_phrase', v_original,
    'applied_proposed_phrase', v_proposed,
    'accepted_at', v_req.accepted_at,
    'previous_text', v_justification,
    'current_text', v_new_justification
  );
end;
$function$;

-- ------------------------------------------------------------
-- 5) Mükerrer/iptal kapatma: yalnız yanıtsız açık istek
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_close_candidate_correction_request(
  p_request_id uuid,
  p_reason text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
  v_row public.candidate_correction_requests%rowtype;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_status_before text;
begin
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT (
       private.current_user_has_admin_permission('ai.manage')
       OR private.current_user_has_admin_permission('questions.approve')
     )
  THEN
    RAISE EXCEPTION 'yetki_yetersiz';
  END IF;

  IF length(v_reason) < 5 THEN
    RAISE EXCEPTION 'gecersiz_kapatma_gerekcesi';
  END IF;
  IF length(v_reason) > 2000 THEN
    RAISE EXCEPTION 'kapatma_gerekcesi_uzun';
  END IF;

  SELECT * INTO v_row
  FROM public.candidate_correction_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'duzeltme_istegi_bulunamadi';
  END IF;

  IF v_row.status = 'closed_duplicate' THEN
    RETURN jsonb_build_object(
      'ok', true, 'already', true,
      'request_id', v_row.id,
      'status', v_row.status,
      'closed_reason', v_row.closed_reason
    );
  END IF;

  IF v_row.status NOT IN ('recorded', 'dispatched')
     OR v_row.teacher_response IS NOT NULL
  THEN
    RAISE EXCEPTION 'yanitlanmis_istek_kapatilamaz';
  END IF;

  v_status_before := v_row.status;

  UPDATE public.candidate_correction_requests
     SET status = 'closed_duplicate',
         closed_at = now(),
         closed_by = auth.uid(),
         closed_reason = v_reason
   WHERE id = v_row.id
   RETURNING * INTO v_row;

  INSERT INTO public.admin_audit_log (
    actor_user_id, action_code, entity_type, entity_id, before_data, after_data
  ) VALUES (
    auth.uid(),
    'candidate_correction.close_duplicate',
    'ai_question_staging',
    v_row.staging_question_id,
    jsonb_build_object(
      'correction_request_id', v_row.id,
      'status_before', v_status_before,
      'ceo_dispatch_ref', v_row.ceo_dispatch_ref
    ),
    jsonb_build_object(
      'correction_request_id', v_row.id,
      'status', v_row.status,
      'closed_reason', v_row.closed_reason
    )
  );

  RETURN jsonb_build_object(
    'ok', true, 'already', false,
    'request_id', v_row.id,
    'status', v_row.status,
    'closed_reason', v_row.closed_reason,
    'closed_at', v_row.closed_at
  );
end;
$function$;

-- ------------------------------------------------------------
-- 6) Yetkilendirme (RLS gevşetilmez; yalnız RPC execute)
-- ------------------------------------------------------------
GRANT SELECT ON public.candidate_correction_requests TO authenticated;
GRANT ALL ON public.candidate_correction_requests TO service_role;

GRANT EXECUTE ON FUNCTION public.admin_record_candidate_correction_request(uuid, text, text)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_record_correction_teacher_response(uuid, text, text, text, text, text, text)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_accept_candidate_correction(uuid, text)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_close_candidate_correction_request(uuid, text)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_record_candidate_correction_request(uuid, text, text)
  FROM anon;
REVOKE ALL ON FUNCTION public.admin_record_correction_teacher_response(uuid, text, text, text, text, text, text)
  FROM anon;
REVOKE ALL ON FUNCTION public.admin_accept_candidate_correction(uuid, text)
  FROM anon;
REVOKE ALL ON FUNCTION public.admin_close_candidate_correction_request(uuid, text)
  FROM anon;
