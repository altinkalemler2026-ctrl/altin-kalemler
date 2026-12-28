-- ============================================================
-- 168_human_review_task_assignment.sql
-- AK-BULK-REVIEW-01 — Paket bazlı insan inceleme GÖREV YÖNETİMİ
-- (süre + özgünlük kapılarının slot düzeyinde atanması, takibi,
--  inceleyici kimliği ve bağımsızlık zorlaması)
--
-- DURUM: TASLAK — yalnız izole disposable QA'da koşulur; canlıya
--   uygulama ayrı açık kullanıcı onayı ister (AGENTS.md; 167 emsali).
--
-- SÖZLEŞME KAYNAKLARI (değiştirilmez, aynen korunur):
--   035/036  submit_* RPC'leri ve run/görev makine durumları
--            (waiting_reviewer_1 → waiting_reviewer_2 → konsensüs).
--            BU MIGRATION submit_* GÖVDELERİNE DOKUNMAZ; yalnız
--            reviews tablolarına nullable kolon + BEFORE INSERT
--            tetiği ekler (geriye dönük uyumlu, 167-öncesi kayıt
--            deseni bozulmaz).
--   026      private.current_user_has_admin_permission /
--            private.has_admin_permission yetki yardımcıları.
--   126      get_candidate_question_batch_detail slot-bazlı HAM
--            inceleme değeri DÖNDÜRMEZ (konsensüs kolonları yalnız)
--            → ikinci inceleyici birincinin sonucunu panelden
--            göremez; bu migration o yüzü kapatmaz, korur.
--   133      private.bulk_gate_candidate_rows sınıf grubu
--            (ready_for_approval vb.) yeniden kullanılır; YENİ grup
--            motoru yoktur.
--   157      ACL sertleştirmesi deseni: yeni tablo RLS AÇIK, politika
--            YOK; erişim yalnız SECURITY DEFINER RPC'ler içindendir.
--
-- TASARIM (yalnız EKSİK GÖREV YÖNETİMİ BAĞLANTISI):
--   P0-GÜVENLİK (AK-BULK-HUMAN-01 §2.5 boşluğu):
--     * ai_solve_time_reviews / ai_originality_reviews
--       + reviewer_user_id uuid NULL — BEFORE INSERT tetiği
--         auth.uid()'yi yakalar (service_role/legacy yol NULL bırakır).
--     * Aynı run'ın iki slotunu AYNI auth.uid() dolduramaz
--       ('reviewer_independence_violation').
--     * Slot için aktif atama varsa ve gönderen atanan değilse yalnız
--       questions.approve sahibi üzerine yazabilir
--       ('review_assignment_mismatch') — yönetici kısıtı açıkça
--       sözleşmeye yazıldı (AK-BULK-REVIEW-01 §5.6).
--     * AFTER INSERT: ilgili açık atama 'completed' işaretlenir
--       (denetim izi: assignments + admin_audit_log).
--   GÖREV YÖNETİMİ:
--     private/public assign_human_review_tasks(batch,jsonb) — toplu,
--       aday bazlı sonuçlu, idempotent (167 kalıbı).
--     private/public list_human_review_tasks(...) — yetki farkında
--       (yönetici hepsi, inceleyici yalnız kendi), limit/sayfa.
--     private/public human_review_package_summary(batch) — yönetici
--       paket özeti; grup sınıfı 133'ten, insan sayacı 035/036'dan.
--     private/public human_review_reviewer_candidates() — ai.manage
--       sahip inceleme havuzu (ad: student_profiles.nickname).
--
-- YAPMAZ: değerlendirme ÜRETMEZ, sonuç KOPYALAMAZ, readiness/onay/
--   kasa yüzeylerine dokunmaz, kapı eşiklerini değiştirmez, toplu
--   insan gönderimi SAĞLAMAZ (görev yönetimi = atama + takip).
--
-- İDEMPOTENT: create or replace + ADD COLUMN IF NOT EXISTS +
--   pg_trigger varlık kontrolü + create table if not exists.
-- ============================================================

BEGIN;

-- ------------------------------------------------------------
-- 1. Kimlik kolonları (nullable → eski kayıtlar ve service_role
--    yolları aynen çalışır; denetim izi yeni gönderimlerde tam)
-- ------------------------------------------------------------
ALTER TABLE public.ai_solve_time_reviews
  ADD COLUMN IF NOT EXISTS reviewer_user_id uuid;

ALTER TABLE public.ai_originality_reviews
  ADD COLUMN IF NOT EXISTS reviewer_user_id uuid;

-- ------------------------------------------------------------
-- 2. Atama tablosu (slot = staging soru + kapı + reviewer_number;
--    run değil run'ın SLOT'ı — run tek seferlik makinedir)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.human_review_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staging_question_id uuid NOT NULL
    REFERENCES public.ai_question_staging(id) ON DELETE CASCADE,
  gate_key text NOT NULL
    CHECK (gate_key IN ('solve_time','originality')),
  reviewer_number smallint NOT NULL
    CHECK (reviewer_number IN (1,2)),
  assignee_id uuid NOT NULL,
  assigned_by uuid NOT NULL,
  status text NOT NULL DEFAULT 'assigned'
    CHECK (status IN ('assigned','completed','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Aktif slot tekilliği (eşzamanlı çift atamayı DB keser)
CREATE UNIQUE INDEX IF NOT EXISTS uq_human_review_active_slot
  ON public.human_review_assignments
    (staging_question_id, gate_key, reviewer_number)
  WHERE status = 'assigned';

CREATE INDEX IF NOT EXISTS ix_human_review_assignee_open
  ON public.human_review_assignments (assignee_id)
  WHERE status = 'assigned';

ALTER TABLE public.human_review_assignments ENABLE ROW LEVEL SECURITY;
-- 157 kalıbı: bilinçli olarak politika YOK. Tüm erişim aşağıdaki
-- SECURITY DEFINER RPC iç denetimlerinden geçer.

-- ------------------------------------------------------------
-- 3. Kimlik + bağımsızlık tetikleri (BEFORE INSERT)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.capture_solve_time_review_identity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_other uuid;
  v_assignee uuid;
  v_staging uuid;
BEGIN
  NEW.reviewer_user_id := COALESCE(NEW.reviewer_user_id, v_uid);

  IF v_uid IS NULL THEN
    RETURN NEW; -- service_role / eski işçi yolu: eski sözleşme aynen
  END IF;

  SELECT rv.reviewer_user_id INTO v_other
  FROM public.ai_solve_time_reviews rv
  WHERE rv.verification_run_id = NEW.verification_run_id
    AND rv.reviewer_number <> NEW.reviewer_number
    AND rv.reviewer_user_id IS NOT NULL
  LIMIT 1;

  IF v_other = v_uid THEN
    RAISE EXCEPTION 'reviewer_independence_violation'
      USING ERRCODE = '23514';
  END IF;

  SELECT r.staging_question_id INTO v_staging
  FROM public.ai_solve_time_verification_runs r
  WHERE r.id = NEW.verification_run_id;

  IF v_staging IS NOT NULL THEN
    SELECT a.assignee_id INTO v_assignee
    FROM public.human_review_assignments a
    WHERE a.staging_question_id = v_staging
      AND a.gate_key = 'solve_time'
      AND a.reviewer_number = NEW.reviewer_number
      AND a.status = 'assigned'
    LIMIT 1;

    IF v_assignee IS NOT NULL
       AND v_assignee <> v_uid
       AND NOT private.current_user_has_admin_permission('questions.approve')
    THEN
      RAISE EXCEPTION 'review_assignment_mismatch'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$fn$;

CREATE OR REPLACE FUNCTION private.capture_originality_review_identity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_other uuid;
  v_assignee uuid;
  v_staging uuid;
BEGIN
  NEW.reviewer_user_id := COALESCE(NEW.reviewer_user_id, v_uid);

  IF v_uid IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT rv.reviewer_user_id INTO v_other
  FROM public.ai_originality_reviews rv
  WHERE rv.verification_run_id = NEW.verification_run_id
    AND rv.reviewer_number <> NEW.reviewer_number
    AND rv.reviewer_user_id IS NOT NULL
  LIMIT 1;

  IF v_other = v_uid THEN
    RAISE EXCEPTION 'reviewer_independence_violation'
      USING ERRCODE = '23514';
  END IF;

  SELECT r.staging_question_id INTO v_staging
  FROM public.ai_originality_verification_runs r
  WHERE r.id = NEW.verification_run_id;

  IF v_staging IS NOT NULL THEN
    SELECT a.assignee_id INTO v_assignee
    FROM public.human_review_assignments a
    WHERE a.staging_question_id = v_staging
      AND a.gate_key = 'originality'
      AND a.reviewer_number = NEW.reviewer_number
      AND a.status = 'assigned'
    LIMIT 1;

    IF v_assignee IS NOT NULL
       AND v_assignee <> v_uid
       AND NOT private.current_user_has_admin_permission('questions.approve')
    THEN
      RAISE EXCEPTION 'review_assignment_mismatch'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$fn$;

-- AFTER INSERT: görev kapanışı (denetim izi assignment satırında kalır)
CREATE OR REPLACE FUNCTION private.complete_solve_time_review_assignment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_staging uuid;
BEGIN
  SELECT r.staging_question_id INTO v_staging
  FROM public.ai_solve_time_verification_runs r
  WHERE r.id = NEW.verification_run_id;

  IF v_staging IS NOT NULL THEN
    UPDATE public.human_review_assignments a
    SET status = 'completed', updated_at = now()
    WHERE a.staging_question_id = v_staging
      AND a.gate_key = 'solve_time'
      AND a.reviewer_number = NEW.reviewer_number
      AND a.status = 'assigned';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE OR REPLACE FUNCTION private.complete_originality_review_assignment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_staging uuid;
BEGIN
  SELECT r.staging_question_id INTO v_staging
  FROM public.ai_originality_verification_runs r
  WHERE r.id = NEW.verification_run_id;

  IF v_staging IS NOT NULL THEN
    UPDATE public.human_review_assignments a
    SET status = 'completed', updated_at = now()
    WHERE a.staging_question_id = v_staging
      AND a.gate_key = 'originality'
      AND a.reviewer_number = NEW.reviewer_number
      AND a.status = 'assigned';
  END IF;
  RETURN NEW;
END;
$fn$;

-- Tetik varlık kontrolü (167 "drop trigger yok" ilkesi)
DO $do$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_solve_time_review_identity'
      AND tgrelid = 'public.ai_solve_time_reviews'::regclass
  ) THEN
    CREATE TRIGGER trg_solve_time_review_identity
      BEFORE INSERT ON public.ai_solve_time_reviews
      FOR EACH ROW
      EXECUTE FUNCTION private.capture_solve_time_review_identity();
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_originality_review_identity'
      AND tgrelid = 'public.ai_originality_reviews'::regclass
  ) THEN
    CREATE TRIGGER trg_originality_review_identity
      BEFORE INSERT ON public.ai_originality_reviews
      FOR EACH ROW
      EXECUTE FUNCTION private.capture_originality_review_identity();
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_solve_time_review_assignment_complete'
      AND tgrelid = 'public.ai_solve_time_reviews'::regclass
  ) THEN
    CREATE TRIGGER trg_solve_time_review_assignment_complete
      AFTER INSERT ON public.ai_solve_time_reviews
      FOR EACH ROW
      EXECUTE FUNCTION private.complete_solve_time_review_assignment();
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_originality_review_assignment_complete'
      AND tgrelid = 'public.ai_originality_reviews'::regclass
  ) THEN
    CREATE TRIGGER trg_originality_review_assignment_complete
      AFTER INSERT ON public.ai_originality_reviews
      FOR EACH ROW
      EXECUTE FUNCTION private.complete_originality_review_assignment();
  END IF;
END;
$do$;

-- ------------------------------------------------------------
-- 4. Atama RPC'si (topluluk, aday bazlı sonuçlu, idempotent)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.assign_human_review_tasks(
  p_batch_id uuid,
  p_items jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_actor uuid := auth.uid();
  v_item jsonb;
  v_staging uuid;
  v_gate text;
  v_slot smallint;
  v_assignee uuid;
  v_admin boolean;
  v_run_status text;
  v_existing public.human_review_assignments%ROWTYPE;
  v_cross uuid;
  v_reviewed boolean;
  v_results jsonb := '[]'::jsonb;
  v_result text;
  v_reason text;
  v_counts jsonb;
  v_batch_exists boolean;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'authentication_required' USING ERRCODE = '42501';
  END IF;

  v_admin :=
       private.current_user_has_admin_permission('ai.manage')
    OR private.current_user_has_admin_permission('questions.approve');

  IF NOT v_admin THEN
    RAISE EXCEPTION 'assignment_permission_required' USING ERRCODE = '42501';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'invalid_items' USING ERRCODE = '22023';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.candidate_question_batches b WHERE b.id = p_batch_id
  ) INTO v_batch_exists;
  IF NOT v_batch_exists THEN
    RAISE EXCEPTION 'batch_not_found' USING ERRCODE = '22023';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_result := 'rejected';
    v_reason := NULL;

    v_staging := NULLIF(v_item ->> 'staging_question_id','')::uuid;
    v_gate := NULLIF(v_item ->> 'gate_key','');
    v_slot := NULLIF(v_item ->> 'reviewer_number','')::smallint;
    v_assignee := NULLIF(v_item ->> 'assignee_id','')::uuid;

    IF v_staging IS NULL OR v_gate IS NULL OR v_slot IS NULL
       OR v_assignee IS NULL
       OR v_gate NOT IN ('solve_time','originality')
       OR v_slot NOT IN (1,2)
    THEN
      v_results := v_results || jsonb_build_array(jsonb_build_object(
        'staging_question_id', v_item -> 'staging_question_id',
        'status', v_result, 'reason_code', 'invalid_item'));
      CONTINUE;
    END IF;

    -- Aday bu pakette mi + terminal değil mi? (Paket üyeliğinin tek
    -- kanonik bağlayıcısı candidate_batch_candidate_results — 117/133;
    -- staging.import_batch_id Excel import_batches FK'sidir, YANLIŞ
    -- paket kimliği değildir.)
    IF NOT EXISTS (
      SELECT 1
      FROM public.candidate_batch_candidate_results ccr
      JOIN public.ai_question_staging s ON s.id = ccr.staging_question_id
      WHERE ccr.batch_id = p_batch_id
        AND ccr.staging_question_id = v_staging
        AND s.staging_status NOT IN ('rejected','promoted')
    ) THEN
      v_results := v_results || jsonb_build_array(jsonb_build_object(
        'staging_question_id', v_staging,
        'gate_key', v_gate, 'reviewer_number', v_slot,
        'status', v_result, 'reason_code', 'not_in_batch_or_terminal'));
      CONTINUE;
    END IF;

    -- Run açık ve insan sırasındaysa atanabilir
    SELECT CASE v_gate
             WHEN 'solve_time' THEN (
               SELECT r.status FROM public.ai_solve_time_verification_runs r
               WHERE r.staging_question_id = v_staging)
             ELSE (
               SELECT r.status FROM public.ai_originality_verification_runs r
               WHERE r.staging_question_id = v_staging)
           END
    INTO v_run_status;

    IF v_run_status IS NULL THEN
      v_reason := 'run_not_started';
    ELSIF v_run_status NOT IN ('waiting_reviewer_1','waiting_reviewer_2') THEN
      v_reason := 'run_not_in_human_queue';
    END IF;

    IF v_reason IS NOT NULL THEN
      v_results := v_results || jsonb_build_array(jsonb_build_object(
        'staging_question_id', v_staging,
        'gate_key', v_gate, 'reviewer_number', v_slot,
        'status', v_result, 'reason_code', v_reason));
      CONTINUE;
    END IF;

    -- Atanan kişi gerçek inceleme yetkilisi mi (ai.manage)?
    IF NOT private.has_admin_permission(v_assignee, 'ai.manage') THEN
      v_results := v_results || jsonb_build_array(jsonb_build_object(
        'staging_question_id', v_staging,
        'gate_key', v_gate, 'reviewer_number', v_slot,
        'status', v_result, 'reason_code', 'assignee_not_reviewer'));
      CONTINUE;
    END IF;

    -- Slot zaten doğrulanmış mı (görev bitti mi)?
    SELECT EXISTS (
      SELECT 1
      FROM (
        SELECT rv.reviewer_number FROM public.ai_solve_time_reviews rv
        JOIN public.ai_solve_time_verification_runs r
          ON r.id = rv.verification_run_id
        WHERE r.staging_question_id = v_staging
          AND v_gate = 'solve_time'
        UNION ALL
        SELECT rv.reviewer_number FROM public.ai_originality_reviews rv
        JOIN public.ai_originality_verification_runs r
          ON r.id = rv.verification_run_id
        WHERE r.staging_question_id = v_staging
          AND v_gate = 'originality'
      ) x
      WHERE x.reviewer_number = v_slot
    ) INTO v_reviewed;

    IF v_reviewed THEN
      v_results := v_results || jsonb_build_array(jsonb_build_object(
        'staging_question_id', v_staging,
        'gate_key', v_gate, 'reviewer_number', v_slot,
        'status', 'completed', 'reason_code', 'already_reviewed'));
      CONTINUE;
    END IF;

    -- Bağımsızlık: diğer slot aynı kişiye atanmış olamaz
    SELECT a.assignee_id INTO v_cross
    FROM public.human_review_assignments a
    WHERE a.staging_question_id = v_staging
      AND a.gate_key = v_gate
      AND a.reviewer_number <> v_slot
      AND a.status = 'assigned'
      AND a.assignee_id = v_assignee
    LIMIT 1;

    IF v_cross IS NOT NULL THEN
      v_results := v_results || jsonb_build_array(jsonb_build_object(
        'staging_question_id', v_staging,
        'gate_key', v_gate, 'reviewer_number', v_slot,
        'status', v_result, 'reason_code', 'independence_conflict'));
      CONTINUE;
    END IF;

    -- İdempotent / yeniden atama
    SELECT * INTO v_existing
    FROM public.human_review_assignments a
    WHERE a.staging_question_id = v_staging
      AND a.gate_key = v_gate
      AND a.reviewer_number = v_slot
      AND a.status = 'assigned'
    LIMIT 1;

    IF FOUND AND v_existing.assignee_id = v_assignee THEN
      v_result := 'already_assigned';
    ELSIF FOUND THEN
      UPDATE public.human_review_assignments a
      SET status = 'cancelled', updated_at = now()
      WHERE a.id = v_existing.id;
      INSERT INTO public.human_review_assignments
        (staging_question_id, gate_key, reviewer_number,
         assignee_id, assigned_by)
      VALUES
        (v_staging, v_gate, v_slot, v_assignee, v_actor);
      v_result := 'reassigned';
    ELSE
      BEGIN
        INSERT INTO public.human_review_assignments
          (staging_question_id, gate_key, reviewer_number,
           assignee_id, assigned_by)
        VALUES
          (v_staging, v_gate, v_slot, v_assignee, v_actor);
        v_result := 'assigned';
      EXCEPTION WHEN unique_violation THEN
        v_result := 'already_assigned'; -- eşzamanlı yarış: kazanan korundu
      END;
    END IF;

    v_results := v_results || jsonb_build_array(jsonb_build_object(
      'staging_question_id', v_staging,
      'gate_key', v_gate, 'reviewer_number', v_slot,
      'assignee_id', v_assignee,
      'status', v_result,
      'reason_code', CASE WHEN v_result = 'rejected'
                          THEN 'assignment_failed' ELSE NULL END));
  END LOOP;

  SELECT jsonb_build_object(
    'assigned', count(*) FILTER (WHERE s = 'assigned'),
    'reassigned', count(*) FILTER (WHERE s = 'reassigned'),
    'already_assigned', count(*) FILTER (WHERE s = 'already_assigned'),
    'rejected', count(*) FILTER (WHERE s = 'rejected')
  )
  INTO v_counts
  FROM (
    SELECT r ->> 'status' AS s FROM jsonb_array_elements(v_results) r
  ) t;

  IF jsonb_array_length(v_results) > 0 THEN
    INSERT INTO public.admin_audit_log
      (actor_user_id, action_code, entity_type, entity_id,
       before_data, after_data)
    VALUES (
      v_actor,
      'human_review_assignment.assign',
      'candidate_question_batch',
      p_batch_id,
      '{}'::jsonb,
      jsonb_build_object('counts', v_counts, 'results', v_results)
    );
  END IF;

  RETURN v_counts || jsonb_build_object('results', v_results);
END;
$fn$;

-- ------------------------------------------------------------
-- 5. Görev listesi RPC'si (yetki farkında; limit/sayfa)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.list_human_review_tasks(
  p_batch_id uuid DEFAULT NULL,
  p_gate_key text DEFAULT NULL,
  p_scope text DEFAULT 'open',
  p_mine_only boolean DEFAULT false,
  p_page integer DEFAULT 1,
  p_limit integer DEFAULT 100
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  WITH t AS (
    SELECT
      a.id AS assignment_id,
      a.staging_question_id,
      ccr.batch_id AS import_batch_id,
      ccr.client_question_id,
      ccr.candidate_index AS candidate_position,
      a.gate_key,
      a.reviewer_number,
      a.assignee_id,
      COALESCE(sp.nickname, a.assignee_id::text) AS assignee_name,
      a.status,
      a.created_at,
      CASE a.gate_key
        WHEN 'solve_time' THEN (
          SELECT r.status FROM public.ai_solve_time_verification_runs r
          WHERE r.staging_question_id = a.staging_question_id)
        ELSE (
          SELECT r.status FROM public.ai_originality_verification_runs r
          WHERE r.staging_question_id = a.staging_question_id)
      END AS run_status
    FROM public.human_review_assignments a
    JOIN public.candidate_batch_candidate_results ccr
      ON ccr.staging_question_id = a.staging_question_id
    LEFT JOIN public.student_profiles sp ON sp.id = a.assignee_id
    WHERE auth.uid() IS NOT NULL
      -- Yetki farkındalığı: yönetici (mine_only değilse) hepsini görür;
      -- yönetici olmayan VEYA mine_only isteyen YALNIZ kendi görevlerini.
      AND (
        (
          (
            private.current_user_has_admin_permission('ai.manage')
            OR private.current_user_has_admin_permission('questions.approve')
            OR private.current_user_has_admin_permission('questions.edit')
          )
          AND NOT COALESCE(p_mine_only, false)
        )
        OR a.assignee_id = auth.uid()
      )
      AND (p_batch_id IS NULL OR ccr.batch_id = p_batch_id)
      AND (NULLIF(p_gate_key,'') IS NULL
           OR a.gate_key = NULLIF(p_gate_key,''))
      AND CASE COALESCE(p_scope,'open')
              WHEN 'completed' THEN a.status = 'completed'
              WHEN 'all' THEN true
              ELSE a.status = 'assigned'
          END
  ),
  numbered AS (
    -- total SAYFADAN BAĞIMSIZ olmalı: pencere LIMIT ÖNCESİ tam kümede
    -- hesaplanır (S12b QA bulgusu)
    SELECT t.*,
           count(*) OVER () AS total_count,
           row_number() OVER (ORDER BY t.candidate_position, t.gate_key,
                              t.reviewer_number) AS rn
    FROM t
  ),
  paged AS (
    SELECT x.* FROM numbered x
    ORDER BY x.rn
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500)
    OFFSET (GREATEST(COALESCE(p_page, 1), 1) - 1)
          * LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500)
  )
  SELECT jsonb_build_object(
    'total', COALESCE((SELECT max(n.total_count) FROM numbered n), 0),
    'page', GREATEST(COALESCE(p_page, 1), 1),
    'limit', LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500),
    'scope', CASE COALESCE(p_scope,'open')
               WHEN 'completed' THEN 'completed'
               WHEN 'all' THEN 'all'
               ELSE 'open' END,
    'restricted_to_self', NOT (
        private.current_user_has_admin_permission('ai.manage')
        OR private.current_user_has_admin_permission('questions.approve')
        OR private.current_user_has_admin_permission('questions.edit')
      ) OR COALESCE(p_mine_only, false),
    'items', COALESCE(
      jsonb_agg(to_jsonb(p) - 'total_count' - 'rn'
        ORDER BY p.candidate_position, p.gate_key, p.reviewer_number)
      FILTER (WHERE p.assignment_id IS NOT NULL),
      '[]'::jsonb)
  )
  FROM paged p;
$fn$;

-- ------------------------------------------------------------
-- 6. Paket özeti (yönetici ekranı) — grup sınıfı 133'ten, insan
--    sayacı 035/036 run durumlarından
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.human_review_package_summary(
  p_batch_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_admin boolean;
  v_solve jsonb;
  v_orig jsonb;
  v_auto bigint := 0;
  v_ready bigint := 0;
  v_total bigint := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'authentication_required' USING ERRCODE = '42501';
  END IF;

  v_admin :=
       private.current_user_has_admin_permission('ai.manage')
    OR private.current_user_has_admin_permission('questions.approve')
    OR private.current_user_has_admin_permission('questions.edit');

  IF NOT v_admin THEN
    RAISE EXCEPTION 'summary_permission_required' USING ERRCODE = '42501';
  END IF;

  SELECT count(*) INTO v_total
  FROM public.candidate_batch_candidate_results ccr
  JOIN public.ai_question_staging s ON s.id = ccr.staging_question_id
  WHERE ccr.batch_id = p_batch_id
    AND s.staging_status NOT IN ('rejected','promoted');

  SELECT
    count(*) FILTER (WHERE (value ->> 'group') <> 'waiting'),
    count(*) FILTER (WHERE (value ->> 'group') = 'ready_for_approval')
  INTO v_auto, v_ready
  FROM jsonb_array_elements(private.bulk_gate_candidate_rows(p_batch_id));

  SELECT jsonb_build_object(
    'open', count(*) FILTER (WHERE r.status = 'waiting_reviewer_1'),
    'second', count(*) FILTER (WHERE r.status = 'waiting_reviewer_2'),
    'verified', count(*) FILTER (WHERE r.status = 'verified'),
    'blocked', count(*) FILTER (
      WHERE r.status NOT IN ('waiting_reviewer_1','waiting_reviewer_2','verified'))
  )
  INTO v_solve
  FROM public.ai_solve_time_verification_runs r
  JOIN public.candidate_batch_candidate_results ccr
    ON ccr.staging_question_id = r.staging_question_id
  WHERE ccr.batch_id = p_batch_id;

  SELECT jsonb_build_object(
    'open', count(*) FILTER (WHERE r.status = 'waiting_reviewer_1'),
    'second', count(*) FILTER (WHERE r.status = 'waiting_reviewer_2'),
    'verified', count(*) FILTER (WHERE r.status = 'verified'),
    'blocked', count(*) FILTER (
      WHERE r.status NOT IN ('waiting_reviewer_1','waiting_reviewer_2','verified'))
  )
  INTO v_orig
  FROM public.ai_originality_verification_runs r
  JOIN public.candidate_batch_candidate_results ccr
    ON ccr.staging_question_id = r.staging_question_id
  WHERE ccr.batch_id = p_batch_id;

  RETURN jsonb_build_object(
    'batch_id', p_batch_id,
    'candidates_open_total', v_total,
    'automation_started', v_auto,
    'ready_for_approval', v_ready,
    'solve_time', COALESCE(v_solve, '{}'::jsonb),
    'originality', COALESCE(v_orig, '{}'::jsonb),
    'assignments', jsonb_build_object(
      'assigned', (SELECT count(*) FROM public.human_review_assignments a
                   JOIN public.candidate_batch_candidate_results ccr
                     ON ccr.staging_question_id = a.staging_question_id
                   WHERE ccr.batch_id = p_batch_id
                     AND a.status = 'assigned'),
      'completed', (SELECT count(*) FROM public.human_review_assignments a
                    JOIN public.candidate_batch_candidate_results ccr
                      ON ccr.staging_question_id = a.staging_question_id
                    WHERE ccr.batch_id = p_batch_id
                      AND a.status = 'completed')
    )
  );
END;
$fn$;

-- ------------------------------------------------------------
-- 7. İnceleme havuzu (atama seçici — yalnız kimlik+ad, gövde yok)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.human_review_reviewer_candidates()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_admin boolean;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'authentication_required' USING ERRCODE = '42501';
  END IF;

  v_admin :=
       private.current_user_has_admin_permission('ai.manage')
    OR private.current_user_has_admin_permission('questions.approve');

  IF NOT v_admin THEN
    RAISE EXCEPTION 'reviewer_pool_permission_required' USING ERRCODE = '42501';
  END IF;

  RETURN (
    SELECT jsonb_agg(x ORDER BY x.assignee_name)
    FROM (
      SELECT DISTINCT
        ur.user_id AS assignee_id,
        COALESCE(sp.nickname, ur.user_id::text) AS assignee_name
      FROM public.admin_user_roles ur
      JOIN public.admin_roles r ON r.id = ur.role_id
      JOIN public.admin_role_permissions rp ON rp.role_id = r.id
      JOIN public.admin_permissions p ON p.id = rp.permission_id
      LEFT JOIN public.student_profiles sp ON sp.id = ur.user_id
      WHERE p.permission_code = 'ai.manage'
    ) x
  );
END;
$fn$;

REVOKE ALL ON FUNCTION private.assign_human_review_tasks(uuid, jsonb)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.list_human_review_tasks(uuid, text, text, boolean, integer, integer)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.human_review_package_summary(uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.human_review_reviewer_candidates()
  FROM PUBLIC, anon, authenticated;

-- 167 kalıbı: SECURITY INVOKER public sarmalayıcının çalışması için
-- private'a çağrı hakkı (iç yetki kontrolleri RPC gövdesindedir).
-- service_role YOK: insan görev yüzeyi yalnız kullanıcı oturumları içindir.
GRANT EXECUTE ON FUNCTION private.assign_human_review_tasks(uuid, jsonb)
  TO authenticated;
GRANT EXECUTE ON FUNCTION private.list_human_review_tasks(uuid, text, text, boolean, integer, integer)
  TO authenticated;
GRANT EXECUTE ON FUNCTION private.human_review_package_summary(uuid)
  TO authenticated;
GRANT EXECUTE ON FUNCTION private.human_review_reviewer_candidates()
  TO authenticated;

-- ------------------------------------------------------------
-- 8. Public sarmalayıcılar (038/167 kalıbı: SECURITY INVOKER sql,
--    search_path='')
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.assign_human_review_tasks(
  p_batch_id uuid,
  p_items jsonb
)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT private.assign_human_review_tasks(p_batch_id, p_items);
$$;

CREATE OR REPLACE FUNCTION public.list_human_review_tasks(
  p_batch_id uuid DEFAULT NULL,
  p_gate_key text DEFAULT NULL,
  p_scope text DEFAULT 'open',
  p_mine_only boolean DEFAULT false,
  p_page integer DEFAULT 1,
  p_limit integer DEFAULT 100
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT private.list_human_review_tasks(
    p_batch_id, p_gate_key, p_scope, p_mine_only, p_page, p_limit);
$$;

CREATE OR REPLACE FUNCTION public.human_review_package_summary(
  p_batch_id uuid
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT private.human_review_package_summary(p_batch_id);
$$;

CREATE OR REPLACE FUNCTION public.human_review_reviewer_candidates()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT private.human_review_reviewer_candidates();
$$;

REVOKE ALL ON FUNCTION public.assign_human_review_tasks(uuid, jsonb)
  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_human_review_tasks(uuid, text, text, boolean, integer, integer)
  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.human_review_package_summary(uuid)
  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.human_review_reviewer_candidates()
  FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.assign_human_review_tasks(uuid, jsonb)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_human_review_tasks(uuid, text, text, boolean, integer, integer)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.human_review_package_summary(uuid)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.human_review_reviewer_candidates()
  TO authenticated;

-- ------------------------------------------------------------
-- 9. FINAL — kurulum doğrulaması (fail-closed)
-- ------------------------------------------------------------
DO $final$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'ai_solve_time_reviews'
      AND column_name = 'reviewer_user_id'
  ) THEN
    RAISE EXCEPTION 'FINAL_168: reviewer_user_id eksik (solve_time)';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'ai_originality_reviews'
      AND column_name = 'reviewer_user_id'
  ) THEN
    RAISE EXCEPTION 'FINAL_168: reviewer_user_id eksik (originality)';
  END IF;

  IF (SELECT count(*) FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      WHERE c.relname IN ('ai_solve_time_reviews','ai_originality_reviews')
        AND t.tgname IN ('trg_solve_time_review_identity',
                         'trg_originality_review_identity',
                         'trg_solve_time_review_assignment_complete',
                         'trg_originality_review_assignment_complete')) <> 4 THEN
    RAISE EXCEPTION 'FINAL_168: insan incelemesi tetikleri eksik';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname = 'uq_human_review_active_slot'
  ) THEN
    RAISE EXCEPTION 'FINAL_168: aktif slot tekillik indeksi eksik';
  END IF;

  RAISE NOTICE 'FINAL_168_OK';
END;
$final$;

COMMIT;
