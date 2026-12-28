-- ============================================================
-- 191 — E5 PLAN KATMANI: RESETLENMİŞ PROMOTED ADAYLAR YENİDEN PLANLANIR
--
-- 190 sınıflandırmayı düzeltti (promoted + waiting_* => 'waiting') ama
-- private.bulk_gate_plan (133) promoted/rejected adayları kapı durumuna
-- Bakmadan 'terminal_candidate' olarak atlıyordu; bu yüzden düzeltme
-- sonrası toplanan promoted adaylar motor tarafından 'mukerrer_veya_
-- tamamlanmis' işaretlenip görev üretmiyordu (R11 §5 E5 E2E kanıtı).
--
-- En küçük değişiklik: terminal atlama yalnız rejected için koşulsuz;
-- promoted için YALNIZ üç toplu kapıdan hiçbiri 'waiting_*' durumunda
-- değilse uygulanır (190 kural 2 ile birebir aynı sözleşme). waiting_*
-- kapıları olan promoted aday kapı döngüsüne girer; oradaki mevcut
-- kurallar (already_completed / human_decided / duplicate_pending_task)
-- aynen geçerlidir — eski doğrulanmış kapılar yeniden ÇALIŞTIRILMAZ.
-- ============================================================
BEGIN;

CREATE OR REPLACE FUNCTION private.bulk_gate_plan(p_batch_id uuid, p_scope text, p_candidate_ids uuid[], p_gates text[], p_group_filter text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_rows jsonb;
  v_row jsonb;
  v_task jsonb;
  v_tasks jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb;
  v_human_queue jsonb := '[]'::jsonb;
  v_batch_count integer := 0;
  v_selected integer := 0;
  v_gate text;
  v_role text;
  v_status text;
  v_reason text;
  v_group text;
  v_need_start boolean;
  v_run_id uuid;
  v_staging uuid;
BEGIN
  v_rows := private.bulk_gate_candidate_rows(p_batch_id);

  FOR v_row IN
    SELECT value FROM jsonb_array_elements(v_rows) AS t(value)
  LOOP
    v_batch_count := v_batch_count + 1;
    v_staging := (v_row ->> 'staging_question_id')::uuid;
    v_group := private.bulk_gate_classify(v_row);

    -- KAPSAM
    IF p_scope = 'selection' THEN
      IF NOT (
        v_staging = ANY(COALESCE(p_candidate_ids, ARRAY[]::uuid[]))
      ) THEN
        CONTINUE;
      END IF;
    ELSIF p_scope = 'filter' THEN
      IF p_group_filter IS NOT NULL AND v_group <> p_group_filter THEN
        CONTINUE;
      END IF;
    ELSE
      RAISE EXCEPTION 'Invalid bulk scope.';
    END IF;

    v_selected := v_selected + 1;

    -- Kapanmış aday (191: 188 reset'iyle 'waiting_*' kapıya dönmüş
    -- promoted aday yeniden denetlenebilir — 190 kural 2 ile aynı
    -- sözleşme; rejected davranışı DEĞİŞMEZ.)
    IF (v_row ->> 'staging_status') IN ('rejected', 'promoted')
       AND NOT (
         (v_row ->> 'staging_status') = 'promoted'
         AND (
           coalesce(v_row -> 'gates' -> 'answer' ->> 'status', '') LIKE 'waiting_%'
           OR coalesce(v_row -> 'gates' -> 'curriculum' ->> 'status', '') LIKE 'waiting_%'
           OR coalesce(v_row -> 'gates' -> 'quality' ->> 'status', '') LIKE 'waiting_%'
         )
       )
    THEN
      v_skipped := v_skipped || jsonb_build_object(
        'staging_question_id', v_staging,
        'candidate_position', v_row ->> 'candidate_position',
        'gate_key', NULL,
        'reason_code', 'terminal_candidate'
      );
      CONTINUE;
    END IF;

    FOR v_gate IN SELECT unnest(COALESCE(p_gates, ARRAY[]::text[]))
    LOOP
      v_role := NULL;
      v_reason := NULL;
      v_need_start := false;
      v_run_id := NULL;
      v_status := v_row -> 'gates' -> v_gate ->> 'status';

      IF v_gate = 'answer' THEN
        v_run_id := (v_row -> 'gates' -> 'answer' ->> 'run_id')::uuid;
        IF v_status IS NULL THEN
          v_role := 'solver_1';
          v_need_start := true;
        ELSIF v_status = 'waiting_solver_1' THEN
          v_role := 'solver_1';
        ELSIF v_status = 'waiting_solver_2' THEN
          v_role := 'solver_2';
        ELSIF v_status = 'verified' THEN
          v_reason := 'already_completed';
        ELSIF v_status IN ('needs_human_review', 'low_confidence') THEN
          v_reason := 'human_review_required';
        ELSIF v_status IN ('answer_mismatch', 'solver_disagreement') THEN
          v_reason := 'mismatch';
        ELSIF v_status = 'rejected' THEN
          v_reason := 'rejected';
        ELSE
          v_reason := 'gate_not_ready';
        END IF;
      ELSE
        -- curriculum / quality: gözden geçiren 1-2
        v_run_id := (v_row -> 'gates' -> v_gate ->> 'run_id')::uuid;
        IF v_status IS NULL THEN
          v_role := 'reviewer_1';
          v_need_start := true;
        ELSIF v_status = 'waiting_reviewer_1' THEN
          v_role := 'reviewer_1';
        ELSIF v_status = 'waiting_reviewer_2' THEN
          v_role := 'reviewer_2';
        ELSIF v_status = 'verified' THEN
          v_reason := 'already_completed';
        ELSIF v_status IN ('needs_human_review', 'low_confidence') THEN
          v_reason := 'human_review_required';
        ELSIF v_status IN (
          'grade_mismatch', 'subject_mismatch', 'topic_mismatch',
          'subtopic_mismatch', 'outcome_mismatch', 'prerequisite_violation',
          'language_problem', 'scientific_problem', 'ambiguity_problem',
          'option_quality_problem', 'difficulty_mismatch',
          'cognitive_mismatch', 'question_type_mismatch', 'rejected'
        ) THEN
          v_reason := 'mismatch';
        ELSE
          v_reason := 'gate_not_ready';
        END IF;
      END IF;

      -- İnsan kararı verilmiş kapı yeniden çalıştırılmaz
      IF v_reason IS NULL
         AND (v_row -> 'gates' -> v_gate ->> 'human_decision') IS NOT NULL
      THEN
        v_reason := 'human_decided';
      END IF;

      IF v_reason IS NOT NULL THEN
        v_skipped := v_skipped || jsonb_build_object(
          'staging_question_id', v_staging,
          'candidate_position', v_row ->> 'candidate_position',
          'gate_key', v_gate,
          'reason_code', v_reason
        );
        CONTINUE;
      END IF;

      -- Aynı kapı için bekleyen/çalışan görev varsa ikinci kopya oluşmaz
      IF EXISTS (
        SELECT 1
        FROM public.admin_bulk_gate_tasks t
        JOIN public.admin_bulk_gate_runs r
          ON r.id = t.bulk_run_id
        WHERE t.staging_question_id = v_staging
          AND t.gate_key = v_gate
          AND t.status IN ('pending', 'running')
          AND r.batch_id = p_batch_id
      ) THEN
        v_skipped := v_skipped || jsonb_build_object(
          'staging_question_id', v_staging,
          'candidate_position', v_row ->> 'candidate_position',
          'gate_key', v_gate,
          'reason_code', 'duplicate_pending_task'
        );
        CONTINUE;
      END IF;

      v_task := jsonb_build_object(
        'staging_question_id', v_staging,
        'candidate_position', v_row ->> 'candidate_position',
        'gate_key', v_gate,
        'gate_role', v_role,
        'need_start', v_need_start,
        'gate_run_id', v_run_id,
        'content_snapshot', v_row -> 'content_snapshot'
      );
      v_tasks := v_tasks || v_task;
    END LOOP;

    -- İnsan ölçümü gerektiren kapılar ayrı kuyrukta
    IF (v_row -> 'gates' -> 'solve_time' ->> 'status') IS NULL
       OR (v_row -> 'gates' -> 'originality' ->> 'status') IS NULL
    THEN
      v_human_queue := v_human_queue || jsonb_build_object(
        'staging_question_id', v_staging,
        'candidate_position', v_row ->> 'candidate_position',
        'reason_code', 'human_measurement_required',
        'gates', jsonb_build_array('solve_time', 'originality')
      );
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'batch_id', p_batch_id,
    'scope', p_scope,
    'group_filter', p_group_filter,
    'gates', to_jsonb(COALESCE(p_gates, ARRAY[]::text[])),
    'batch_candidate_count', v_batch_count,
    'selected_candidate_count', v_selected,
    'tasks', v_tasks,
    'skipped', v_skipped,
    'human_queue', v_human_queue,
    'planned_model_calls', jsonb_array_length(v_tasks),
    'cost_estimate_status', 'unavailable',
    'cost_estimate_minor_units', NULL,
    'cost_currency', NULL
  );
END;
$function$;

REVOKE ALL ON FUNCTION private.bulk_gate_plan(uuid, text, uuid[], text[], text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.bulk_gate_plan(uuid, text, uuid[], text[], text)
  TO service_role;

COMMIT;

SELECT '191 uygulandi' AS sonuc;
