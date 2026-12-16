-- ============================================================
-- 190 — E5/E6 VERİ BÜTÜNLÜĞÜ: PROMOTED YENİDEN DENETİM + GÖNDERİM FENSİ
--
-- Kapsam (R11 §5/§6 bulguları, en küçük güvenli değişiklik):
--
-- E5 — PROMOTED YENİDEN DENETİM BOŞLUĞU
--   188 içerik tetikçisi promoted adayların kapılarını da
--   'waiting_*' durumuna sıfırlıyor; ancak 189 bulk_gate_classify
--   kural 2 promoted'u KOŞULSUZ 'closed' saydığı için sıfırlanmış
--   kapılar hiçbir denetim işi tarafından toplanmıyordu. Düzeltme:
--   promoted + 'waiting_*' kapı => 'waiting' (yeniden denetlenebilir);
--   kararı kapanmış (rejected / promoted-onaylı) davranışı DEĞİŞMEZ.
--   Ayrıca promoted adayın içeriği değiştiğinde aktif kasa üyelikleri
--   metadata'ya 'staging_icerik_degisti' damgası alır (kopya içeriği
--   değişmez; operatör kaymayı üyeden görebilir).
--
-- E6 — BAYAT SONUÇ PENCERESİ (GÖNDERİM FENSİ)
--   İşçi içeriği yalnız model çağrısı ÖNCESİNDE doğruluyor; çağrı
--   sırasında içerik değişirse 188 reset'i kapıyı temizler, fakat
--   submit_* RPC'leri görev bağı olmadığı için bayat sonucu
--   sıfırlanmış run'a yazabiliyordu (eski içerik × yeni içerik karışık
--   konsensüs riski). complete/requeue zaten 152 ile fensli; eksik
--   olan üç submit RPC'sine isteğe bağlı p_task_id fensi eklenir:
--   görev verildiyse sunucu, görev anlık görüntüsünü ANLIK içerikle
--   karşılaştırır ve görev durumunu denetler; uyumsuzsa sonuç
--   YAZILMAZ (exception). p_task_id göndermeyen etkileşimli çağrılar
--   (panel akışları) BİREBİR eski davranışla devam eder.
-- ============================================================
BEGIN;

-- ------------------------------------------------------------
-- 1) E6 fens yardımcısı
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.bulk_gorev_muhteva_fensi(
  p_task_id uuid,
  p_gate_key text,
  p_run_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_task    record;
  v_staging uuid;
  v_simdi   jsonb;
BEGIN
  SELECT t.content_snapshot, t.staging_question_id, t.status, t.gate_key,
         t.gate_run_id
    INTO v_task
    FROM public.admin_bulk_gate_tasks t
   WHERE t.id = p_task_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'bulk_gorev_bulunamadi: %', p_task_id
      USING ERRCODE = '42501';
  END IF;

  IF v_task.gate_key <> p_gate_key OR v_task.gate_run_id IS DISTINCT FROM p_run_id THEN
    RAISE EXCEPTION 'bulk_gorev_kapi_run_uyusmuyor: %', p_task_id
      USING ERRCODE = '42501';
  END IF;

  v_staging := v_task.staging_question_id;

  IF v_task.status <> 'running' THEN
    RAISE EXCEPTION 'bulk_gorev_calismiyor: %', v_task.status
      USING ERRCODE = '42501';
  END IF;

  -- Motor anlık görüntü üreticiyle BİREBİR aynı anahtar/tip kümesi
  -- (186:1177 civarı content_snapshot jsonb_build_object).
  SELECT jsonb_build_object(
           'question_text', s.question_text,
           'option_a', s.option_a, 'option_b', s.option_b,
           'option_c', s.option_c, 'option_d', s.option_d,
           'option_e', s.option_e,
           'proposed_correct_answer', s.proposed_correct_answer,
           'grade_level', s.grade_level,
           'subject_id', s.subject_id,
           'topic_id', s.proposed_topic_id,
           'subtopic_id', s.proposed_subtopic_id,
           'solve_time_seconds', s.proposed_solve_time_seconds,
           'curriculum_version_id', s.proposed_curriculum_version_id
         )
    INTO v_simdi
    FROM public.ai_question_staging s
   WHERE s.id = v_staging;

  IF v_task.content_snapshot IS DISTINCT FROM v_simdi THEN
    RAISE EXCEPTION 'content_changed: görev planlandığı içerik artık geçerli değil'
      USING ERRCODE = '40001';
  END IF;
END;
$fn$;

REVOKE ALL ON FUNCTION private.bulk_gorev_muhteva_fensi(uuid, text, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.bulk_gorev_muhteva_fensi(uuid, text, uuid)
  TO service_role;

-- Eski iki argümanlı yardımcı (varsa) kaldırılır.
DROP FUNCTION IF EXISTS private.bulk_gorev_muhteva_fensi(uuid, uuid);

-- ------------------------------------------------------------
-- 2) E6 — submit_answer_solver_result: isteğe bağlı p_task_id fensi
--    Eski imza DROP edilir; p_task_id göndermeyen çağrılar yeni
--    imzanın varsayılanıyla BİREBİR eski davranışı alır.
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.submit_answer_solver_result(
  uuid, integer, text, numeric, text, text, text, text, jsonb);

CREATE OR REPLACE FUNCTION public.submit_answer_solver_result(
  p_verification_run_id uuid,
  p_solver_number integer,
  p_answer text,
  p_confidence numeric,
  p_provider_name text DEFAULT NULL,
  p_model_name text DEFAULT NULL,
  p_prompt_version text DEFAULT NULL,
  p_reasoning_summary text DEFAULT NULL,
  p_result jsonb DEFAULT '{}'::jsonb,
  p_task_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $fn$
BEGIN
  IF p_task_id IS NOT NULL THEN
    PERFORM private.bulk_gorev_muhteva_fensi(
      p_task_id, 'answer', p_verification_run_id);
  END IF;
  RETURN private.submit_answer_solver_result(
    p_verification_run_id, p_solver_number, p_answer, p_confidence,
    p_provider_name, p_model_name, p_prompt_version, p_reasoning_summary,
    p_result);
END;
$fn$;

REVOKE ALL ON FUNCTION public.submit_answer_solver_result(
  uuid, integer, text, numeric, text, text, text, text, jsonb, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_answer_solver_result(
  uuid, integer, text, numeric, text, text, text, text, jsonb, uuid)
  TO authenticated, service_role;

-- ------------------------------------------------------------
-- 3) E6 — submit_curriculum_fit_review: aynı desen
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.submit_curriculum_fit_review(
  uuid, integer, smallint, uuid, uuid, uuid, uuid,
  numeric, numeric, numeric, numeric, numeric,
  boolean, jsonb, jsonb, numeric, text, text, text, text, jsonb);

CREATE OR REPLACE FUNCTION public.submit_curriculum_fit_review(
  p_verification_run_id uuid,
  p_reviewer_number integer,
  p_suggested_grade_level smallint,
  p_suggested_subject_id uuid,
  p_suggested_topic_id uuid DEFAULT NULL,
  p_suggested_subtopic_id uuid DEFAULT NULL,
  p_suggested_outcome_id uuid DEFAULT NULL,
  p_grade_fit_score numeric DEFAULT NULL,
  p_subject_fit_score numeric DEFAULT NULL,
  p_topic_fit_score numeric DEFAULT NULL,
  p_subtopic_fit_score numeric DEFAULT NULL,
  p_outcome_fit_score numeric DEFAULT NULL,
  p_prerequisite_violation boolean DEFAULT false,
  p_prerequisite_details jsonb DEFAULT '{}'::jsonb,
  p_required_prior_knowledge jsonb DEFAULT '[]'::jsonb,
  p_confidence_score numeric DEFAULT 0,
  p_provider_name text DEFAULT NULL,
  p_model_name text DEFAULT NULL,
  p_prompt_version text DEFAULT NULL,
  p_review_summary text DEFAULT NULL,
  p_details jsonb DEFAULT '{}'::jsonb,
  p_task_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $fn$
BEGIN
  IF p_task_id IS NOT NULL THEN
    PERFORM private.bulk_gorev_muhteva_fensi(
      p_task_id, 'curriculum', p_verification_run_id);
  END IF;
  RETURN private.submit_curriculum_fit_review(
    p_verification_run_id, p_reviewer_number, p_suggested_grade_level,
    p_suggested_subject_id, p_suggested_topic_id, p_suggested_subtopic_id,
    p_suggested_outcome_id, p_grade_fit_score, p_subject_fit_score,
    p_topic_fit_score, p_subtopic_fit_score, p_outcome_fit_score,
    p_prerequisite_violation, p_prerequisite_details,
    p_required_prior_knowledge, p_confidence_score, p_provider_name,
    p_model_name, p_prompt_version, p_review_summary, p_details);
END;
$fn$;

REVOKE ALL ON FUNCTION public.submit_curriculum_fit_review(
  uuid, integer, smallint, uuid, uuid, uuid, uuid,
  numeric, numeric, numeric, numeric, numeric,
  boolean, jsonb, jsonb, numeric, text, text, text, text, jsonb, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_curriculum_fit_review(
  uuid, integer, smallint, uuid, uuid, uuid, uuid,
  numeric, numeric, numeric, numeric, numeric,
  boolean, jsonb, jsonb, numeric, text, text, text, text, jsonb, uuid)
  TO authenticated, service_role;

-- ------------------------------------------------------------
-- 4) E6 — submit_question_quality_review: aynı desen
-- ------------------------------------------------------------
DROP FUNCTION IF EXISTS public.submit_question_quality_review(
  uuid, integer, numeric, numeric, numeric, numeric, numeric, numeric,
  boolean, boolean, boolean, boolean, boolean, boolean, boolean, boolean,
  boolean, boolean, text, text, text, numeric, numeric, numeric, numeric,
  text, text, text, text, jsonb, jsonb, jsonb);

CREATE OR REPLACE FUNCTION public.submit_question_quality_review(
  p_quality_run_id uuid,
  p_reviewer_number integer,
  p_language_score numeric,
  p_scientific_accuracy_score numeric,
  p_clarity_score numeric,
  p_option_quality_score numeric,
  p_age_grade_language_score numeric,
  p_overall_quality_score numeric,
  p_ambiguous_wording boolean DEFAULT false,
  p_multiple_correct_answer_risk boolean DEFAULT false,
  p_no_correct_answer_risk boolean DEFAULT false,
  p_misleading_option_risk boolean DEFAULT false,
  p_scientific_error_detected boolean DEFAULT false,
  p_factual_error_detected boolean DEFAULT false,
  p_grammar_problem_detected boolean DEFAULT false,
  p_age_inappropriate_language boolean DEFAULT false,
  p_missing_information_detected boolean DEFAULT false,
  p_unnecessary_information_problem boolean DEFAULT false,
  p_suggested_difficulty text DEFAULT NULL,
  p_suggested_cognitive_type text DEFAULT NULL,
  p_suggested_primary_question_type text DEFAULT NULL,
  p_difficulty_fit_score numeric DEFAULT NULL,
  p_cognitive_fit_score numeric DEFAULT NULL,
  p_question_type_fit_score numeric DEFAULT NULL,
  p_confidence_score numeric DEFAULT 0,
  p_provider_name text DEFAULT NULL,
  p_model_name text DEFAULT NULL,
  p_prompt_version text DEFAULT NULL,
  p_review_summary text DEFAULT NULL,
  p_problems jsonb DEFAULT '[]'::jsonb,
  p_suggestions jsonb DEFAULT '[]'::jsonb,
  p_metadata jsonb DEFAULT '{}'::jsonb,
  p_task_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $fn$
BEGIN
  IF p_task_id IS NOT NULL THEN
    PERFORM private.bulk_gorev_muhteva_fensi(
      p_task_id, 'quality', p_quality_run_id);
  END IF;
  RETURN private.submit_question_quality_review(
    p_quality_run_id, p_reviewer_number, p_language_score,
    p_scientific_accuracy_score, p_clarity_score, p_option_quality_score,
    p_age_grade_language_score, p_overall_quality_score, p_ambiguous_wording,
    p_multiple_correct_answer_risk, p_no_correct_answer_risk,
    p_misleading_option_risk, p_scientific_error_detected,
    p_factual_error_detected, p_grammar_problem_detected,
    p_age_inappropriate_language, p_missing_information_detected,
    p_unnecessary_information_problem, p_suggested_difficulty,
    p_suggested_cognitive_type, p_suggested_primary_question_type,
    p_difficulty_fit_score, p_cognitive_fit_score, p_question_type_fit_score,
    p_confidence_score, p_provider_name, p_model_name, p_prompt_version,
    p_review_summary, p_problems, p_suggestions, p_metadata);
END;
$fn$;

REVOKE ALL ON FUNCTION public.submit_question_quality_review(
  uuid, integer, numeric, numeric, numeric, numeric, numeric, numeric,
  boolean, boolean, boolean, boolean, boolean, boolean, boolean, boolean,
  boolean, boolean, text, text, text, numeric, numeric, numeric, numeric,
  text, text, text, text, jsonb, jsonb, jsonb, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_question_quality_review(
  uuid, integer, numeric, numeric, numeric, numeric, numeric, numeric,
  boolean, boolean, boolean, boolean, boolean, boolean, boolean, boolean,
  boolean, boolean, text, text, text, numeric, numeric, numeric, numeric,
  text, text, text, text, jsonb, jsonb, jsonb, uuid)
  TO authenticated, service_role;

-- ------------------------------------------------------------
-- 5) E5 — sınıflandırma: promoted + waiting_* => 'waiting'
--    (189 gövdesi korunur; yalnız kural 2 daraltılır.)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.bulk_gate_classify(p_row jsonb)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $fn$
DECLARE
  v_gates jsonb;
  v_bulk jsonb;
  v_readiness jsonb;
BEGIN
  v_gates := COALESCE(p_row -> 'gates', '{}'::jsonb);
  v_bulk := COALESCE(p_row -> 'bulk', '{}'::jsonb);
  v_readiness := COALESCE(p_row -> 'readiness', '{}'::jsonb);

  -- 1) Teknik hata (başarısız VEYA deneme hakkı dolmuş 'skipped')
  IF COALESCE((v_bulk ->> 'failed')::integer, 0) > 0
     OR COALESCE((v_bulk ->> 'skipped')::integer, 0) > 0
  THEN
    RETURN 'technical_error';
  END IF;

  -- 2) Karar kapanmış (190: promoted'un sıfırlanmış kapıları 'waiting'
  --    sayılır; içerik değişimi sonrası yeniden denetim yolu açılır.)
  IF (p_row ->> 'staging_status') = 'rejected' THEN
    RETURN 'closed';
  END IF;
  IF (p_row ->> 'staging_status') = 'promoted' THEN
    IF coalesce(v_gates -> 'answer' ->> 'status', '') LIKE 'waiting_%'
       OR coalesce(v_gates -> 'curriculum' ->> 'status', '') LIKE 'waiting_%'
       OR coalesce(v_gates -> 'quality' ->> 'status', '') LIKE 'waiting_%'
    THEN
      RETURN 'waiting';
    END IF;
    RETURN 'closed';
  END IF;

  -- 3) Çalışıyor
  IF COALESCE((v_bulk ->> 'running')::integer, 0) > 0 THEN
    RETURN 'running';
  END IF;

  -- 4) Düzeltme / uyuşmazlık
  IF (v_gates -> 'answer' ->> 'status') IN (
        'answer_mismatch', 'solver_disagreement', 'rejected'
      )
     OR (v_gates -> 'curriculum' ->> 'status') IN (
        'grade_mismatch', 'subject_mismatch', 'topic_mismatch',
        'subtopic_mismatch', 'outcome_mismatch', 'prerequisite_violation',
        'reviewer_disagreement', 'rejected'
      )
     OR (v_gates -> 'quality' ->> 'status') IN (
        'language_problem', 'scientific_problem', 'ambiguity_problem',
        'option_quality_problem', 'difficulty_mismatch', 'cognitive_mismatch',
        'question_type_mismatch', 'reviewer_disagreement', 'rejected'
      )
     OR (v_gates -> 'solve_time' ->> 'status') IN (
        'producer_mismatch', 'outside_requested_range',
        'reviewer_disagreement', 'rejected'
      )
     OR (v_gates -> 'originality' ->> 'status') IN (
        'low_originality', 'high_similarity', 'possible_duplicate',
        'copyright_risk', 'blocked', 'reviewer_disagreement', 'rejected'
      )
     OR (v_readiness ->> 'status') IN ('blocked', 'rejected')
  THEN
    RETURN 'needs_fix';
  END IF;

  -- 5) Eksik otomatik kontrol var (189 kapsamı)
  IF (v_gates -> 'answer' ->> 'status') IS NULL
     OR (v_gates -> 'curriculum' ->> 'status') IS NULL
     OR (v_gates -> 'quality' ->> 'status') IS NULL
     OR (v_gates -> 'answer' ->> 'status') IN ('waiting_solver_1', 'waiting_solver_2')
     OR (v_gates -> 'curriculum' ->> 'status') IN ('waiting_reviewer_1', 'waiting_reviewer_2')
     OR (v_gates -> 'quality' ->> 'status') IN ('waiting_reviewer_1', 'waiting_reviewer_2')
     OR COALESCE((v_bulk ->> 'pending')::integer, 0) > 0
  THEN
    RETURN 'waiting';
  END IF;

  -- 6) İnsan incelemesi / ölçümü bekliyor
  IF (v_gates -> 'answer' ->> 'status') IN ('needs_human_review', 'low_confidence')
     OR (v_gates -> 'curriculum' ->> 'status') IN ('needs_human_review', 'low_confidence')
     OR (v_gates -> 'quality' ->> 'status') IN ('needs_human_review', 'low_confidence')
     OR (v_gates -> 'solve_time' ->> 'status') IS NULL
     OR (v_gates -> 'originality' ->> 'status') IS NULL
     OR (v_gates -> 'solve_time' ->> 'status') IN (
          'needs_human_review', 'low_confidence',
          'waiting_reviewer_1', 'waiting_reviewer_2'
        )
     OR (v_gates -> 'originality' ->> 'status') IN (
          'needs_human_review', 'low_confidence',
          'waiting_reviewer_1', 'waiting_reviewer_2'
        )
  THEN
    RETURN 'human_pending';
  END IF;

  -- 7) Nihai insan onayı bekliyor
  IF (v_readiness ->> 'status') = 'ready_for_human_review'
     AND COALESCE((v_readiness ->> 'score')::numeric, 0) = 1
  THEN
    RETURN 'ready_for_approval';
  END IF;

  RETURN 'human_pending';
END;
$fn$;

REVOKE ALL ON FUNCTION private.bulk_gate_classify(jsonb)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.bulk_gate_classify(jsonb)
  TO service_role;

-- ------------------------------------------------------------
-- 6) E5 — içerik tetikçisi: promoted adayın aktif kasa üyeliklerine
--    kayma damgası (188 gövdesi korunur; yalnız damga bloğu eklenir).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.toplu_denetim_icerik_yeniden_denetim()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  PERFORM private.toplu_denetim_kaplari_sifirla(NEW.id, 'icerik_degisti');

  IF NEW.staging_status = 'promoted' THEN
    UPDATE public.question_vault_memberships m
       SET metadata = coalesce(m.metadata, '{}'::jsonb)
             || jsonb_build_object(
                  'staging_icerik_degisti', true,
                  'staging_degisim_at', now(),
                  'uyari', 'Kasa kopyası eski içeriği taşır; staging içeriği sonradan değişti.'),
           updated_at = now()
      FROM public.questions q
     WHERE q.question_code = btrim(NEW.proposed_question_code)
       AND m.question_id = q.id
       AND m.membership_status = 'active';
  END IF;

  RETURN NEW;
END;
$fn$;

REVOKE ALL ON FUNCTION private.toplu_denetim_icerik_yeniden_denetim()
  FROM PUBLIC;

COMMIT;

SELECT '190 uygulandi' AS sonuc;
