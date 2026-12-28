-- ============================================================
-- 173 — ADAY DÜZELTME İSTEĞİ (panel "Düzeltme iste" → CEO/öğretmen zinciri)
-- ============================================================
-- AMAÇ (operatör talimatı 2026-12-03):
--   Aday ekranından yönetici düzeltme istediğinde istek, talep (ALT-13) +
--   aday + içeriğin O ANKİ sürümüyle (content_version) ilişkilendirilir;
--   TEK açık istek sözleşmesiyle kaydedilir ve mevcut ALT-13 CEO kartının
--   ÇOCUĞU olarak Matematik öğretmenine yönlendirilir. Öğretmen yanıtı
--   (özgün ifade / önerilen ifade / not) ayrı alanda, adayın detayında
--   gösterilir. Kabul kararı OPERATÖRDE kalır; ai_question_staging'e bu
--   akıştan hiçbir yazma yapılmaz.
--
-- YÜRÜTME DURUMU (2026-12-03): bu sözleşme QA akrev yığınına uygulandı
-- (170/172 ile aynı yürütme kararı). Ana stack'e operatör izni olmadan
-- uygulanmaz. Uygulama sonrası iki düzeltme bu dosyaya işlendi:
--   * digest() → extensions.digest(): fonksiyon search_path'inde
--     extensions yoktu → 42883 (canlı testte kanıtlandı, akrev'de düzeltildi).
--   * GRANT SELECT ... TO authenticated: panel okuması 42501 veriyordu
--     (PostgREST ipucu; akrev'de düzeltildi).
-- ============================================================

CREATE TABLE IF NOT EXISTS public.candidate_correction_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  staging_question_id uuid NOT NULL
    REFERENCES public.ai_question_staging(id) ON DELETE CASCADE,

  generation_request_id uuid
    REFERENCES public.question_generation_requests(id) ON DELETE SET NULL,

  -- Gövde + şıklar + cevap + çözüm toplamının sha256 ön eki (yalnız OK).
  content_version text NOT NULL,

  note text NOT NULL CHECK (length(btrim(note)) >= 5),

  requested_by uuid,

  status text NOT NULL DEFAULT 'recorded'
    CHECK (status IN ('recorded', 'dispatched', 'answered')),

  ceo_card_task_id text,

  -- Gerçek CEO görev kimliği yalnız dispatched satırlarında dolabilir.
  ceo_dispatch_ref jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (status <> 'dispatched' OR coalesce(ceo_dispatch_ref ->> 'task_id', '') <> ''),

  ceo_reason text,

  -- Yalnız admin_record_correction_teacher_response yazar. Operatör karar
  -- notu DEĞİLDİR; kabul kararı operatördedir.
  teacher_response jsonb
    CHECK (status <> 'answered' OR teacher_response IS NOT NULL),

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.candidate_correction_requests IS
  'Aday düzeyi düzeltme isteği (173): talep+aday+içerik sürümüyle bağlı, tek açık istek, CEO kartı üzerinden öğretmen yönlendirmesi, ayrı öğretmen yanıtı alanı.';
COMMENT ON COLUMN public.candidate_correction_requests.teacher_response IS
  'Yalnız admin_record_correction_teacher_response yazar. Operatör karar notu DEĞİLDİR; kabul kararı operatördedir.';

CREATE INDEX IF NOT EXISTS candidate_correction_candidate_idx
  ON public.candidate_correction_requests (staging_question_id, created_at DESC);

-- Idempotlik kilidi: aday başına en fazla TEK açık istek.
CREATE UNIQUE INDEX IF NOT EXISTS candidate_correction_one_open_idx
  ON public.candidate_correction_requests (staging_question_id)
  WHERE status IN ('recorded', 'dispatched');

DROP TRIGGER IF EXISTS trigger_candidate_correction_requests_set_updated_at
  ON public.candidate_correction_requests;
CREATE TRIGGER trigger_candidate_correction_requests_set_updated_at
  BEFORE UPDATE ON public.candidate_correction_requests
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.candidate_correction_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "question admins read candidate corrections"
  ON public.candidate_correction_requests;
CREATE POLICY "question admins read candidate corrections"
  ON public.candidate_correction_requests
  FOR SELECT TO authenticated
  USING (
    private.current_user_has_admin_permission('questions.view')
    OR private.current_user_has_admin_permission('questions.approve')
    OR private.current_user_has_admin_permission('ai.manage')
  );
-- YAZMA POLİTİKASI YOKTUR: tüm yazmalar SECURITY DEFINER RPC'lerinden geçer.

-- ============================================================
-- 1) İstek kaydetme / mevcut açık istekten devam (idempotent)
-- ============================================================
CREATE OR REPLACE FUNCTION public.admin_record_candidate_correction_request(p_staging_question_id uuid, p_note text)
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
  v_ceo_card text;
  v_note text := btrim(coalesce(p_note, ''));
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

  -- Bağlı talebin CEO kartı (170 metadata bağı) panel aksiyonuna taşınır.
  -- question_generation_requests RLS-politikasızdır (fail-closed); panel
  -- yalnız bu SECURITY DEFINER kapıdan okur — politika gevşetilmez.
  -- Kirli değer normalizasyonu: yalnız kanonik UUID ön eki kabul edilir
  -- (talep metadata'sı "<uuid>|<kart-anahtarı>" biçiminde yazılmış olabiliyor;
  -- CEO API tam dizeyle 404 veriyor — canlı kanıt 2026-12-03).
  IF v_request_id IS NOT NULL THEN
    SELECT substring(
             nullif(btrim(coalesce(r.metadata ->> 'ceo_task_id', '')), '')
             from '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
           )
      INTO v_ceo_card
      FROM public.question_generation_requests r
     WHERE r.id = v_request_id;
  END IF;

  -- Tek açık istek sözleşmesi: varsa mevcut döner, YENİ satır yazılmaz.
  SELECT * INTO v_existing
  FROM public.candidate_correction_requests
  WHERE staging_question_id = p_staging_question_id
    AND status IN ('recorded', 'dispatched')
  ORDER BY created_at DESC
  FOR UPDATE;

  IF FOUND THEN
    -- Kart bağı eksik veya normalize edilmemişse talep metadata'sından
    -- doldurulur — yalnız kimlik bağıdır; durum/CEO gönderim alanlarına
    -- dokunulmaz.
    IF (coalesce(v_existing.ceo_card_task_id, '') = ''
        OR v_existing.ceo_card_task_id <> coalesce(v_ceo_card, v_existing.ceo_card_task_id))
       AND v_ceo_card IS NOT NULL
    THEN
      UPDATE public.candidate_correction_requests
         SET ceo_card_task_id = v_ceo_card
       WHERE id = v_existing.id;
    END IF;

    RETURN jsonb_build_object(
      'ok', true,
      'already', true,
      'request_id', v_existing.id,
      'status', v_existing.status,
      'content_version', v_existing.content_version,
      'note', v_existing.note,
      'generation_request_id', v_existing.generation_request_id,
      'ceo_card_task_id', coalesce(
        nullif(substring(coalesce(v_existing.ceo_card_task_id, '')
          from '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'), ''),
        v_ceo_card, ''),
      'ceo_dispatch_ref', v_existing.ceo_dispatch_ref,
      'ceo_reason', v_existing.ceo_reason
    );
  END IF;

  -- ÖNEMLİ: ai_question_staging'e HİÇ yazılmaz — adayın metni, durumu ve
  -- denetim sonuçları bu işlemle değişmez.
  INSERT INTO public.candidate_correction_requests (
    staging_question_id,
    generation_request_id,
    content_version,
    note,
    requested_by,
    status
  ) VALUES (
    p_staging_question_id,
    v_request_id,
    v_content_version,
    v_note,
    nullif(coalesce(auth.uid(), ''), '')::uuid,
    'recorded'
  )
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'ok', true,
    'already', false,
    'request_id', v_row.id,
    'status', v_row.status,
    'content_version', v_row.content_version,
    'note', v_row.note,
    'generation_request_id', v_row.generation_request_id,
    'ceo_card_task_id', coalesce(v_ceo_card, '')
  );
end;
$function$;

-- ============================================================
-- 2) CEO yönlendirme durumunu işleme (yalnız gerçek görev kimliğiyle)
-- ============================================================
CREATE OR REPLACE FUNCTION public.admin_update_candidate_correction_dispatch(p_request_id uuid, p_status text, p_ceo_card_task_id text, p_ceo_dispatch_ref jsonb, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
declare
  v_row public.candidate_correction_requests%rowtype;
begin
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT (
       private.current_user_has_admin_permission('ai.manage')
       OR private.current_user_has_admin_permission('questions.approve')
     )
  THEN
    RAISE EXCEPTION 'yetki_yetersiz';
  END IF;

  IF p_status NOT IN ('recorded', 'dispatched') THEN
    RAISE EXCEPTION 'gecersiz_yonlendirme_durumu';
  END IF;

  SELECT * INTO v_row
  FROM public.candidate_correction_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'duzeltme_istegi_bulunamadi';
  END IF;

  -- Yalnız açık ve henüz gönderilmemiş istek yönlendirilir; dispatched ve
  -- answered satırlarında durum geri alınmaz (CEO çift görev açamaz).
  IF v_row.status <> 'recorded' THEN
    RETURN jsonb_build_object(
      'ok', true, 'changed', false,
      'status', v_row.status,
      'ceo_card_task_id', v_row.ceo_card_task_id,
      'ceo_dispatch_ref', v_row.ceo_dispatch_ref
    );
  END IF;

  IF p_status = 'dispatched'
     AND coalesce(p_ceo_dispatch_ref ->> 'task_id', '') = ''
  THEN
    RAISE EXCEPTION 'gorev_kimliği_zorunlu';
  END IF;

  UPDATE public.candidate_correction_requests
  SET status = p_status,
      ceo_card_task_id = coalesce(p_ceo_card_task_id, ceo_card_task_id),
      ceo_dispatch_ref = CASE
        WHEN p_status = 'dispatched' THEN coalesce(p_ceo_dispatch_ref, '{}'::jsonb)
        ELSE ceo_dispatch_ref
      END,
      ceo_reason = p_reason
  WHERE id = p_request_id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'ok', true, 'changed', true,
    'status', v_row.status,
    'ceo_card_task_id', v_row.ceo_card_task_id,
    'ceo_dispatch_ref', v_row.ceo_dispatch_ref,
    'ceo_reason', v_row.ceo_reason
  );
end;
$function$;

-- ============================================================
-- 3) Öğretmen yanıtının kaydı (CEO/öğretmen hattı veya service_role)
-- ============================================================
CREATE OR REPLACE FUNCTION public.admin_record_correction_teacher_response(p_request_id uuid, p_original_phrase text, p_proposed_phrase text, p_teacher_note text, p_task_id text, p_answered_by text, p_source text)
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

  IF v_row.status = 'answered' THEN
    RETURN jsonb_build_object(
      'ok', true, 'already', true,
      'request_id', v_row.id,
      'teacher_response', v_row.teacher_response
    );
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

-- ============================================================
-- 4) Yetkilendirme
-- ============================================================
-- Panel kullanıcısı (JWT) yalnız RPC'ler üzerinden yazar; okuma RLS
-- politikası + SELECT yetkisiyledir (42501 düzeltmesi, akrev canlı testi).
GRANT SELECT ON public.candidate_correction_requests TO authenticated;
GRANT ALL ON public.candidate_correction_requests TO service_role;

GRANT EXECUTE ON FUNCTION public.admin_record_candidate_correction_request(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_update_candidate_correction_dispatch(uuid, text, text, jsonb, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_record_correction_teacher_response(uuid, text, text, text, text, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_record_candidate_correction_request(uuid, text) FROM anon;
REVOKE ALL ON FUNCTION public.admin_update_candidate_correction_dispatch(uuid, text, text, jsonb, text) FROM anon;
REVOKE ALL ON FUNCTION public.admin_record_correction_teacher_response(uuid, text, text, text, text, text, text) FROM anon;
