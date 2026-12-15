-- ============================================================
-- 189 — SINIFLANDIRMA: YENİDEN DENETİM ADAYLARI 'waiting' KAPSAMINDA
--
-- 135 kural 5 yalnız NULL kapı durumu / bekleyen görevi 'waiting'
-- sayıyordu. Düzeltme sonrası 187/188 reset'iyle kapıları
-- 'waiting_solver_1 / waiting_reviewer_1' durumuna dönen (veya deneme
-- hakkı bitmiş) adaylar 'human_pending' etiketine hapsoluyor ve
-- operatörün açtığı denetim işi (yalnız 'waiting' grubunu toplar) bu
-- adayları hiç görmüyordu. Süregelen kapı çalıştırması olan üç toplu
-- kapı da artık 'waiting' sayılır; insan ölçümü bekleyen
-- solve_time/originality kapılarının davranışı DEĞİŞMEZ.
-- ============================================================
BEGIN;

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

  -- 2) Karar kapanmış
  IF (p_row ->> 'staging_status') IN ('rejected', 'promoted') THEN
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

  -- 5) Eksik otomatik kontrol var (189: süregelen ama görevi kalmamış
  --    kapı çalıştırmaları da yeniden denetim işinin kapsamındadır —
  --    düzeltme sonrası sıfırlanmış ya da deneme hakkı bitmiş adaylar
  --    'human_pending' etiketine hapsolmasın.)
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

REVOKE ALL
  ON FUNCTION private.bulk_gate_classify(jsonb)
  FROM PUBLIC, anon;

GRANT EXECUTE
  ON FUNCTION private.bulk_gate_classify(jsonb)
  TO service_role;

COMMIT;

SELECT '189 uygulandi' AS sonuc;
