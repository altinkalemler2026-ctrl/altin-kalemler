-- ============================================================================
-- qa198_expert_time_tests.sql — AK-09 (198 = eski AK-08 173) fonksiyon takımı
-- Yalnız TEST DB. TEK transaction; sonda ROLLBACK — iz bırakmaz.
-- W1 güncelle+önceki NULL izi · W1b ikinci yazım · W2a-d girdi/varlık redleri
-- W3 yetkisiz authenticated → 42501 · W4 denetim satırı sayısı · V3 128 koruması
-- ============================================================================
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION public._q198_service_role() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE 'SET LOCAL ROLE service_role';
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
END $$;

CREATE FUNCTION public._q198_expect(p_call text, p_needle text, p_case text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE msg text;
BEGIN
  BEGIN
    EXECUTE p_call;
  EXCEPTION WHEN OTHERS THEN
    -- GIRDI redleri ERRCODE 22023 ile gelir (raise_exception DEĞİL);
    -- W3 42501, W2d P0002 — tümü tek yakalayıcıda toplanır.
    msg := SQLERRM;
  END;
  IF msg IS NULL OR msg NOT LIKE '%' || p_needle || '%' THEN
    RAISE EXCEPTION '% FAIL (beklenen: %, gelen: %)', p_case, p_needle, coalesce(msg,'RED YOK');
  END IF;
  RAISE NOTICE '% PASS → %', p_case, p_needle;
END $$;

DO $qa198$
DECLARE
  c_q1     constant uuid := '17fe17fe-0000-4000-8000-0000000000a1';
  c_student constant uuid := '17fe17fe-0000-4000-8000-0000000000a2';
  c_mat    constant uuid := '430903f3-527e-4e12-b7e8-ac0afdb784aa';
  r        jsonb;
  v        integer;
  n        integer;
BEGIN
  -- auth.users yazımı süper kullanıcıyla (service_role'un auth USAGE'ı yok)
  INSERT INTO auth.users (id, email) VALUES (c_student, 'qa198-student@test.local');
  PERFORM public._q198_service_role();
  INSERT INTO public.questions
    (id, question_code, exam_track, grade_level, subject_id, question_text,
     option_a, option_b, option_c, option_d, option_e, correct_answer, difficulty,
     cognitive_type, approval_status, is_active, ownership_status, license_status,
     commercial_use_allowed, estimated_solve_time_seconds)
  VALUES
    (c_q1, 'QA198-MAT-W-001', 'TYT', 9, c_mat, 'QA198 uzman süre sahte sorusu',
     'A','B','C','D','E','C','medium','application','approved', true,'ai_original','approved', false, 95);

  -- W1: ilk yazım, önceki NULL
  r := public.admin_set_expert_solution_time(c_q1, 90);
  IF r->>'status' <> 'updated' OR (r->>'before') IS NOT NULL OR (r->>'after')::int <> 90 THEN
    RAISE EXCEPTION 'W1 FAIL: %', r;
  END IF;
  RAISE NOTICE 'W1 PASS → updated, before=NULL, after=90';

  -- W1b: ikinci yazım (before=90)
  r := public.admin_set_expert_solution_time(c_q1, 120);
  SELECT expert_solution_time_seconds INTO v FROM public.questions WHERE id = c_q1;
  IF v <> 120 OR (r->>'before')::int <> 90 THEN
    RAISE EXCEPTION 'W1b FAIL: kolon=% r=%', v, r;
  END IF;
  RAISE NOTICE 'W1b PASS → kolon=120, before=90';

  -- W2: girdi/varlık redleri
  PERFORM public._q198_expect(
    format('SELECT public.admin_set_expert_solution_time(%L, 0)', c_q1), '1..3600', 'W2a');
  PERFORM public._q198_expect(
    format('SELECT public.admin_set_expert_solution_time(%L, 3601)', c_q1), '1..3600', 'W2b');
  PERFORM public._q198_expect(
    format('SELECT public.admin_set_expert_solution_time(%L, NULL)', c_q1), '1..3600', 'W2c');
  PERFORM public._q198_expect(
    'SELECT public.admin_set_expert_solution_time(''17fe17fe-0000-4000-8000-0000000000ff''::uuid, 60)',
    'bulunamadı', 'W2d');

  -- W3: yetkisiz authenticated → 42501
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims',
    json_build_object('role','authenticated','sub',c_student::text)::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM public._q198_expect(
    format('SELECT public.admin_set_expert_solution_time(%L, 60)', c_q1),
    'questions.edit yetkisi gerekli', 'W3');

  -- W4: denetim izi = 2 yazım, ilki before=NULL
  -- (admin_audit_log 157 gereği service_role'e bile kapalı — okuma
  -- ayrıcalıklı oturumda yapılıyor; bu kapalı olmanın kendisi bulgudur.)
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  SELECT count(*) INTO n FROM public.admin_audit_log
   WHERE entity_id = c_q1 AND action_code = 'question.expert_solution_time.set';
  IF n <> 2 THEN RAISE EXCEPTION 'W4 FAIL: denetim=% beklenen 2', n; END IF;
  SELECT count(*) INTO n FROM public.admin_audit_log
   WHERE entity_id = c_q1 AND action_code = 'question.expert_solution_time.set'
     AND before_data->>'expert_solution_time_seconds' IS NULL;
  IF n <> 1 THEN RAISE EXCEPTION 'W4b FAIL: before=NULL izi=% beklenen 1', n; END IF;
  RAISE NOTICE 'W4 PASS → 2 denetim satırı, before=NULL izi doğrulandı';

  -- V3 koruması: 128 CHECK'i hâlâ ayakta (198 yalnız T kolonuna yazar)
  SELECT count(*) INTO n FROM pg_constraint
   WHERE conrelid = 'public.questions'::regclass
     AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%expert_solution_time_seconds%';
  IF n < 1 THEN RAISE EXCEPTION 'V3 FAIL: 128 T-kolon CHECK yok'; END IF;
  RAISE NOTICE 'V3 PASS → 128 puanlama CHECK korunuyor';

  RAISE NOTICE 'QA198 KABUL TAKIMI: W1-W4 + V3 geçti (işlemler ROLLBACK ediliyor).';
END
$qa198$;

ROLLBACK;
