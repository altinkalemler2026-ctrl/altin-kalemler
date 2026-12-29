-- ============================================================================
-- qa171_weekly_placement_tests.sql   (DRAFT — yalnız QA: supabase_db_akrev)
-- ============================================================================
-- 171 + 171b kabul takımı. TEK transaction içinde koşar ve sonda ROLLBACK ile
-- geri alınır; QA'da fixture izi bırakmaz. Yalnız deterministik sahte fixture
-- kullanır — gerçek soru stoğuna/gerçek kullanıcılara dokunmaz.
--
-- Koşum:
--   docker exec -i supabase_db_akrev psql -U postgres -d postgres \
--     -v ON_ERROR_STOP=1 -f - < drafts/ak-weekly-placement-171/qa171_weekly_placement_tests.sql
--
-- Kapsanan sözleşmeler
--   T01  onaylı soru → üyelik + weekly_vault_placements TEK işlemde
--   T02  tekrar = idempotent (çift kayıt yok)
--   T03  alt konu kazanımdan otomatik çözülür
--   T04  alt konu çözümlenemiyorsa red (fail-closed)
--   T05  zorluk uyumsuz / T06 sınıf-ders uyumsuz / T07 onaysız soru
--   T08  BİY.10.1.6 → K9 reddi (erken içerik) + yarım kayıt yok
--   T09  BİY.10.1.6 → K10 tatil haftası reddi (yeni konu payı 0)
--   T10  BİY.10.1.6 → K11 kabulü (kapı topyekûn bloke etmiyor)
--   T11  akademik kasa reddi (167 alanı korunuyor)
--   T12  151 tek-aktif-kasa reddi
--   T13  151 indeksi + 065/158 yerleşim tetikleyicisi ayakta
--   T14  yerleşim yazımı patlarsa üyelik de geri alınır (atomiklik)
--   T15  uygunluk bayrağının karar düzeyinde doğrulanması
--   T16  haftalık seçim probe'u: uygun soru görünür, zorla yerleşen erken içerik görünmez
--   T17  antrenman seçim yolu (select_training_questions): erken içerik elenir
--   T18  preview dönüş-tipi geçişi: DROP/CREATE kalıbı sürüklenmiş imzayı
--        şifalandırır (QA zincir 171 kök nedeni "cannot change return type")
--   T19  ACL katmanlama (171+199): private kapı anon+authenticated'a KAPALI;
--        private yazıcı anon'a KAPALI, authenticated 199 sözleşmesiyle AÇIK;
--        service_role + public wrapper erişimleri tam; runtime: kapı
--        permission denied, yazıcı iç kapıya ulaşır (A3)
-- ============================================================================
\set ON_ERROR_STOP on

BEGIN;

-- ---------------------------------------------------------------- yardımcılar
CREATE FUNCTION public._q171_expect_fail(p_call text, p_needle text, p_case text)
RETURNS text LANGUAGE plpgsql AS $fn$
DECLARE msg text;
BEGIN
  BEGIN
    EXECUTE p_call;
  EXCEPTION WHEN raise_exception THEN
    msg := SQLERRM;
  END;
  IF msg IS NULL THEN
    RAISE EXCEPTION '% FAIL: beklenen red gelmedi (aranan: %)', p_case, p_needle;
  END IF;
  IF msg NOT LIKE '%' || p_needle || '%' THEN
    RAISE EXCEPTION '% FAIL: gerekçe "%" yerine "%" geldi', p_case, p_needle, msg;
  END IF;
  RAISE NOTICE '% PASS → %', p_case, p_needle;
  RETURN msg;
END $fn$;

CREATE FUNCTION public._q171_service_role()
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  EXECUTE 'SET LOCAL ROLE service_role';
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
END $fn$;

CREATE FUNCTION public._q171_reset_role()
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
END $fn$;

DO $qa171$
DECLARE
  -- ---- QA gerçek kimlikleri ------------------------------------------------
  c_mat             constant uuid := '430903f3-527e-4e12-b7e8-ac0afdb784aa';
  c_bio             constant uuid := '71191e01-220a-4682-9351-3d62631308d2';
  c_sub_mat914      constant uuid := 'a6090000-0000-4000-8000-000000000004';
  c_out_mat914      constant uuid := 'a7090000-0000-4000-8000-000000000004';
  c_sub_bio016      constant uuid := 'b5100000-0000-4000-8000-000000000006';
  c_out_bio016      constant uuid := 'b6100000-0000-4000-8000-000000000006';
  c_profile         constant uuid := 'a2000000-0000-4000-8000-0000000000c1';

  -- ---- fixture kimlikleri (171'e ayrılmış aralık) --------------------------
  c_admin           constant uuid := '171e171e-0000-4000-8000-000000000001';
  c_student         constant uuid := '171e171e-0000-4000-8000-000000000002';
  c_q_mat           constant uuid := '171e171e-1000-4000-8000-000000000001';
  c_q_mat_easy      constant uuid := '171e171e-1000-4000-8000-000000000002';
  c_q_mat_unmapped  constant uuid := '171e171e-1000-4000-8000-000000000003';
  c_q_bio016        constant uuid := '171e171e-1000-4000-8000-000000000004';
  c_q_draft         constant uuid := '171e171e-1000-4000-8000-000000000005';
  c_q_151           constant uuid := '171e171e-1000-4000-8000-000000000006';
  c_q_atomic        constant uuid := '171e171e-1000-4000-8000-000000000007';
  c_q_bio_past      constant uuid := '171e171e-1000-4000-8000-000000000008';
  c_q_bio_future    constant uuid := '171e171e-1000-4000-8000-000000000009';
  c_q_mat_auto      constant uuid := '171e171e-1000-4000-8000-000000000010';
  c_v_acad          constant uuid := '171e171e-2000-4000-8000-000000000001';
  c_fixture         constant jsonb := '{"qa_fixture":"ak-weekly-placement-171"}'::jsonb;

  -- ---- çalışma zamanı ------------------------------------------------------
  v_mat_k6          uuid;
  v_bio_k9          uuid;
  v_bio_k10         uuid;
  v_bio_k11         uuid;
  v_bio_k12         uuid;
  v_sub_past        uuid;
  v_sub_future      uuid;
  v_ctx             jsonb;
  r                 jsonb;
  n                 integer;
  v_ids             uuid[];
  v_res             jsonb;
  v_retset          boolean;
  v_is_record       boolean;
  v_all_len         integer;
  v_in_first_uuid   boolean;
  v_result          text;
  v_drift_msg       text;
  v_acl_ok          boolean;
BEGIN
  -- ==========================================================================
  -- S0 FIXTURE'LAR
  -- ==========================================================================
  SELECT id INTO v_mat_k6  FROM public.question_vaults WHERE vault_code = '9.Matematik.orta.06';
  SELECT id INTO v_bio_k9  FROM public.question_vaults WHERE vault_code = '10.Biyoloji.kolay.09';
  SELECT id INTO v_bio_k10 FROM public.question_vaults WHERE vault_code = '10.Biyoloji.kolay.10';
  SELECT id INTO v_bio_k11 FROM public.question_vaults WHERE vault_code = '10.Biyoloji.kolay.11';
  SELECT id INTO v_bio_k12 FROM public.question_vaults WHERE vault_code = '10.Biyoloji.kolay.12';
  IF v_mat_k6 IS NULL OR v_bio_k9 IS NULL OR v_bio_k10 IS NULL
     OR v_bio_k11 IS NULL OR v_bio_k12 IS NULL THEN
    RAISE EXCEPTION 'S0 FAIL: hedef haftalık kasalardan biri QA''da yok.';
  END IF;

  -- Tarih bombasız seçim yolu alt konuları: en işlenmiş ve en ileri alt konu.
  SELECT m.subtopic_id INTO v_sub_past
    FROM public.curriculum_subtopic_week_map m
   WHERE m.academic_year = '2026-2027' AND m.grade_level = 10 AND m.subject_id = c_bio
   ORDER BY m.first_instruction_week ASC LIMIT 1;
  SELECT m.subtopic_id INTO v_sub_future
    FROM public.curriculum_subtopic_week_map m
   WHERE m.academic_year = '2026-2027' AND m.grade_level = 10 AND m.subject_id = c_bio
   ORDER BY m.first_instruction_week DESC LIMIT 1;
  IF v_sub_past IS NULL OR v_sub_future IS NULL OR v_sub_past = v_sub_future THEN
    RAISE EXCEPTION 'S0 FAIL: Biyoloji 10 işlenmiş/ileri alt konu uçları çözülemedi.';
  END IF;

  INSERT INTO auth.users (id, email) VALUES
    (c_admin,   'qa171-admin@test.local'),
    (c_student, 'qa171-student@test.local');

  INSERT INTO public.student_profiles (id, grade_level, nickname) VALUES
    (c_student, 10, 'QA171-OGRENCI');

  INSERT INTO public.question_vaults
    (id, vault_code, name, vault_type, grade_level, subject_id, difficulty_level,
     is_active, allow_practice, allow_competition, allow_one_v_one, allow_exam,
     manual_question_assignment_allowed, is_dynamic, metadata)
  VALUES
    (c_v_acad, 'QA171-AKADEMIK-MAT9-MEDIUM', 'QA171 sahte akademik havuz', 'academic',
     9, c_mat, 'medium', true, true, false, false, false, true, false, c_fixture);

  INSERT INTO public.questions
    (id, question_code, exam_track, grade_level, subject_id, question_text,
     option_a, option_b, option_c, option_d, option_e, correct_answer, difficulty,
     cognitive_type, approval_status, is_active, ownership_status, license_status,
     commercial_use_allowed, estimated_solve_time_seconds)
  VALUES
    (c_q_mat,          'QA171-MAT-M-001', 'TYT', 9,  c_mat, 'QA171 sahte orta soru',
     'A','B','C','D','E','C','medium','application','approved', true,'ai_original','approved', false, 95),
    (c_q_mat_easy,     'QA171-MAT-E-002', 'TYT', 9,  c_mat, 'QA171 sahte kolay soru',
     'A','B','C','D','E','A','easy','application','approved', true,'ai_original','approved', false, 60),
    (c_q_mat_unmapped, 'QA171-MAT-M-003', 'TYT', 9,  c_mat, 'QA171 eşlemesiz sahte soru',
     'A','B','C','D','E','B','medium','application','approved', true,'ai_original','approved', false, 95),
    (c_q_bio016,       'QA171-BIO-E-004', 'TYT', 10, c_bio, 'QA171 BIY.10.1.6 sahte sorusu',
     'A','B','C','D','E','D','easy','application','approved', true,'ai_original','approved', false, 70),
    (c_q_draft,        'QA171-MAT-M-005', 'TYT', 9,  c_mat, 'QA171 onaysiz sahte soru',
     'A','B','C','D','E','C','medium','application','needs_review', false,'ai_original','approved', false, 95),
    (c_q_151,          'QA171-MAT-M-006', 'TYT', 9,  c_mat, 'QA171 iki kasa sahte sorusu',
     'A','B','C','D','E','C','medium','application','approved', true,'ai_original','approved', false, 95),
    (c_q_atomic,       'QA171-MAT-M-007', 'TYT', 9,  c_mat, 'QA171 atomiklik sahte sorusu',
     'A','B','C','D','E','C','medium','application','approved', true,'ai_original','approved', false, 95),
    (c_q_bio_past,     'QA171-BIO-E-008', 'TYT', 10, c_bio, 'QA171 islenmis alt konu sahte sorusu',
     'A','B','C','D','E','A','easy','application','approved', true,'ai_original','approved', false, 70),
    (c_q_bio_future,   'QA171-BIO-E-009', 'TYT', 10, c_bio, 'QA171 ileri alt konu sahte sorusu',
     'A','B','C','D','E','B','easy','application','approved', true,'ai_original','approved', false, 70),
    (c_q_mat_auto,     'QA171-MAT-M-010', 'TYT', 9,  c_mat, 'QA171 otomatik cozum sahte sorusu',
     'A','B','C','D','E','C','medium','application','approved', true,'ai_original','approved', false, 95);

  INSERT INTO public.question_outcome_mappings
    (question_id, outcome_id, mapping_source, confidence, review_status, is_primary)
  VALUES
    (c_q_mat,          c_out_mat914, 'manual', 1.0, 'approved', true),
    (c_q_mat_easy,     c_out_mat914, 'manual', 1.0, 'approved', true),
    (c_q_mat_auto,     c_out_mat914, 'manual', 1.0, 'approved', true),
    (c_q_draft,        c_out_mat914, 'manual', 1.0, 'approved', true),
    (c_q_151,          c_out_mat914, 'manual', 1.0, 'approved', true),
    (c_q_atomic,       c_out_mat914, 'manual', 1.0, 'approved', true),
    (c_q_bio016,       c_out_bio016, 'manual', 1.0, 'approved', true),
    (c_q_bio_past,     c_out_bio016, 'manual', 1.0, 'approved', true),
    (c_q_bio_future,   c_out_bio016, 'manual', 1.0, 'approved', true);

  -- Öğrenci seçim penceresi: BIY.10.1.6 hafta 1'den beri işlenmiş sayılır.
  INSERT INTO public.curriculum_schedule_items
    (schedule_profile_id, grade_level, subject_id, outcome_id, start_week)
  VALUES (c_profile, 10, c_bio, c_out_bio016, 1);

  RAISE NOTICE 'S0 PASS: fixture hazır (4 gerçek haftalık kasa + 1 sahte akademik kasa + 10 sahte soru).';

  PERFORM public._q171_service_role();

  -- ==========================================================================
  -- T01 ONAYLI SORU → ÜYELİK + HAFTALIK YERLEŞİM TEK İŞLEMDE
  -- ==========================================================================
  r := public.place_question_in_weekly_vault(v_mat_k6, c_q_mat, c_sub_mat914, 'manual', c_admin);
  IF r->>'status' <> 'placed'
     OR r->>'membership_result' <> 'created'
     OR r->>'placement_result' <> 'created' THEN
    RAISE EXCEPTION 'T01 FAIL: %', r;
  END IF;

  SELECT count(*) INTO n FROM public.question_vault_memberships
   WHERE question_id = c_q_mat AND membership_status = 'active';
  IF n <> 1 THEN RAISE EXCEPTION 'T01 FAIL: aktif üyelik % (1 olmalı).', n; END IF;

  SELECT count(*) INTO n FROM public.weekly_vault_placements
   WHERE question_id = c_q_mat AND placement_status = 'active';
  IF n <> 1 THEN RAISE EXCEPTION 'T01 FAIL: aktif yerleşim % (1 olmalı).', n; END IF;

  SELECT count(*) INTO n FROM public.weekly_vault_placements
   WHERE question_id = c_q_mat AND subtopic_id = c_sub_mat914
     AND placement_source = 'manual'
     AND metadata->'week_context'->>'limit_i' = '6'
     AND metadata->'week_context'->>'dagitim_grubu' = 'yeni_islenen';
  IF n <> 1 THEN RAISE EXCEPTION 'T01 FAIL: yerleşim kanıt metadata''sı eksik.'; END IF;

  PERFORM public._q171_reset_role();
  SELECT count(*) INTO n FROM public.admin_audit_log
   WHERE action_code = 'vault_assignment.weekly_place'
     AND entity_id = c_q_mat AND actor_user_id = c_admin;
  IF n <> 1 THEN RAISE EXCEPTION 'T01 FAIL: denetim satırı % (1 olmalı).', n; END IF;
  PERFORM public._q171_service_role();

  RAISE NOTICE 'T01 PASS: üyelik + yerleşim birlikte yazıldı (K6, yeni_islenen, denetim satırı var).';

  -- ==========================================================================
  -- T02 IDEMPOTENT TEKRAR
  -- ==========================================================================
  r := public.place_question_in_weekly_vault(v_mat_k6, c_q_mat, c_sub_mat914, 'manual', c_admin);
  IF r->>'status' <> 'already' THEN
    RAISE EXCEPTION 'T02 FAIL: ikinci çağrı → %', r->>'status';
  END IF;
  SELECT count(*) INTO n FROM public.question_vault_memberships WHERE question_id = c_q_mat;
  IF n <> 1 THEN RAISE EXCEPTION 'T02 FAIL: üyelik sayısı %.', n; END IF;
  SELECT count(*) INTO n FROM public.weekly_vault_placements WHERE question_id = c_q_mat;
  IF n <> 1 THEN RAISE EXCEPTION 'T02 FAIL: yerleşim sayısı %.', n; END IF;
  RAISE NOTICE 'T02 PASS: tekrar çağrı "already" döndü, sayılar 1/1 kaldı.';

  -- ==========================================================================
  -- T03 ALT KONUNUN KAZANIMDAN OTOMATİK ÇÖZÜLMESİ
  -- ==========================================================================
  PERFORM public._q171_reset_role();
  UPDATE public.curriculum_outcomes SET subtopic_id = c_sub_mat914 WHERE id = c_out_mat914;
  PERFORM public._q171_service_role();

  r := public.place_question_in_weekly_vault(v_mat_k6, c_q_mat_auto, NULL, 'auto', c_admin);
  IF r->>'status' <> 'placed' OR (r->>'subtopic_id')::uuid <> c_sub_mat914 THEN
    RAISE EXCEPTION 'T03 FAIL: otomatik çözüm olmadı → %', r;
  END IF;
  RAISE NOTICE 'T03 PASS: p_subtopic_id verilmeden alt konu kazanımdan çözüldü.';

  PERFORM public._q171_reset_role();
  UPDATE public.curriculum_outcomes SET subtopic_id = NULL WHERE id = c_out_mat914;
  PERFORM public._q171_service_role();

  -- ==========================================================================
  -- T04-T12 KAPI RED MATRİSİ
  -- ==========================================================================
  PERFORM public._q171_expect_fail(
    format('SELECT public.place_question_in_weekly_vault(%L, %L, NULL, %L, %L)',
           v_mat_k6, c_q_mat_unmapped, 'manual', c_admin),
    'alt_konu_cozulemedi', 'T04');
  SELECT count(*) INTO n FROM public.weekly_vault_placements WHERE question_id = c_q_mat_unmapped;
  IF n <> 0 THEN RAISE EXCEPTION 'T04 FAIL: reddedilen soru yerleşim bıraktı.'; END IF;

  PERFORM public._q171_expect_fail(
    format('SELECT public.place_question_in_weekly_vault(%L, %L, %L, %L, %L)',
           v_mat_k6, c_q_mat_easy, c_sub_mat914, 'manual', c_admin),
    'zorluk_uyumsuz', 'T05');

  PERFORM public._q171_expect_fail(
    format('SELECT public.place_question_in_weekly_vault(%L, %L, %L, %L, %L)',
           v_mat_k6, c_q_bio016, c_sub_bio016, 'manual', c_admin),
    'uyumsuz', 'T06');

  PERFORM public._q171_expect_fail(
    format('SELECT public.place_question_in_weekly_vault(%L, %L, %L, %L, %L)',
           v_mat_k6, c_q_draft, c_sub_mat914, 'manual', c_admin),
    'soru_onaysiz', 'T07');

  PERFORM public._q171_expect_fail(
    format('SELECT public.place_question_in_weekly_vault(%L, %L, %L, %L, %L)',
           v_bio_k9, c_q_bio016, c_sub_bio016, 'manual', c_admin),
    'erken_icerik', 'T08');
  SELECT count(*) INTO n FROM public.weekly_vault_placements WHERE question_id = c_q_bio016;
  IF n <> 0 THEN RAISE EXCEPTION 'T08 FAIL: reddedilen yerleşim satır bıraktı (%).', n; END IF;
  SELECT count(*) INTO n FROM public.question_vault_memberships WHERE question_id = c_q_bio016;
  IF n <> 0 THEN RAISE EXCEPTION 'T08 FAIL: reddedilen yerleşim üyelik bıraktı (%).', n; END IF;

  PERFORM public._q171_expect_fail(
    format('SELECT public.place_question_in_weekly_vault(%L, %L, %L, %L, %L)',
           v_bio_k10, c_q_bio016, c_sub_bio016, 'manual', c_admin),
    'tatil_haftasinda_yeni_konu', 'T09');

  -- T10 aynı soru K11'de KABUL (kapı seçici, topyekûn engel değil)
  r := public.place_question_in_weekly_vault(v_bio_k11, c_q_bio016, c_sub_bio016, 'manual', c_admin);
  IF r->>'status' <> 'placed' THEN
    RAISE EXCEPTION 'T10 FAIL: K11 kabul etmeliydi → %', r;
  END IF;
  SELECT count(*) INTO n FROM public.weekly_vault_placements
   WHERE question_id = c_q_bio016 AND vault_id = v_bio_k11 AND placement_status = 'active';
  IF n <> 1 THEN RAISE EXCEPTION 'T10 FAIL: K11 yerleşimi yazılmadı.'; END IF;
  RAISE NOTICE 'T10 PASS: BİY.10.1.6 K9/K10 reddedildi, K11 kabul edildi (seçici kapı).';

  -- T11 akademik kasa 171'in alanı değil (167 korunuyor)
  PERFORM public._q171_expect_fail(
    format('SELECT public.place_question_in_weekly_vault(%L, %L, %L, %L, %L)',
           c_v_acad, c_q_atomic, c_sub_mat914, 'manual', c_admin),
    'kasa_haftalik_degil', 'T11');

  -- T12 151: başka kasada aktif üyelik
  PERFORM public._q171_reset_role();
  INSERT INTO public.question_vault_memberships
    (vault_id, question_id, membership_source, membership_status,
     practice_eligible, competition_eligible, one_v_one_eligible, exam_eligible,
     eligibility_reason, assigned_by, metadata)
  VALUES
    (c_v_acad, c_q_151, 'manual', 'active', true, false, false, false,
     '{"source_rule":"qa171-fixture"}'::jsonb, c_admin, c_fixture);
  PERFORM public._q171_service_role();

  PERFORM public._q171_expect_fail(
    format('SELECT public.place_question_in_weekly_vault(%L, %L, %L, %L, %L)',
           v_mat_k6, c_q_151, c_sub_mat914, 'manual', c_admin),
    'baska_kasada_aktif', 'T12');

  -- ==========================================================================
  -- T13 151 İNDEKSİ + 065/158 TETİKLEYİCİSİ AYAKTA
  -- ==========================================================================
  v_res := NULL;
  PERFORM public._q171_reset_role();
  BEGIN
    INSERT INTO public.question_vault_memberships
      (vault_id, question_id, membership_source, membership_status,
       practice_eligible, competition_eligible, one_v_one_eligible, exam_eligible,
       eligibility_reason, assigned_by, metadata)
    VALUES
      (v_mat_k6, c_q_151, 'manual', 'active', true, false, false, false,
       '{"source_rule":"qa171-fixture"}'::jsonb, c_admin, c_fixture);
  EXCEPTION WHEN unique_violation THEN
    v_res := '{"ok":true}'::jsonb;
  END;
  PERFORM public._q171_service_role();
  IF v_res IS NULL THEN
    RAISE EXCEPTION 'T13 FAIL: uq_question_active_single_vault ikinci aktif üyeliğe izin verdi.';
  END IF;
  RAISE NOTICE 'T13a PASS: 151 tek-aktif-kasa indeksi yazıcı dışında da çalışıyor.';

  v_res := NULL;
  PERFORM public._q171_reset_role();
  BEGIN
    INSERT INTO public.weekly_vault_placements
      (vault_id, question_id, subtopic_id, placement_source, placement_status, placed_by)
    VALUES (c_v_acad, c_q_atomic, c_sub_mat914, 'manual', 'active', c_admin);
  EXCEPTION WHEN raise_exception THEN
    v_res := jsonb_build_object('msg', SQLERRM);
  END;
  PERFORM public._q171_service_role();
  IF v_res IS NULL OR v_res->>'msg' NOT ILIKE '%weekly%' THEN
    RAISE EXCEPTION 'T13b FAIL: 065/158 haftalık yerleşim tetikleyicisi gevşemiş (%).',
      coalesce(v_res->>'msg', 'red yok');
  END IF;
  RAISE NOTICE 'T13b PASS: weekly_vault_placements yalnız weekly kasayı kabul ediyor (tetikleyici ayakta).';

  -- ==========================================================================
  -- T14 ATOMİKLİK: YERLEŞİM PATLARSA ÜYELİK DE GELMEZ
  -- ==========================================================================
  PERFORM public._q171_reset_role();
  EXECUTE format(
    'ALTER TABLE public.weekly_vault_placements ADD CONSTRAINT _qa171_atomic_check CHECK (question_id <> %L::uuid)',
    c_q_atomic);
  PERFORM public._q171_service_role();

  v_res := NULL;
  BEGIN
    PERFORM public.place_question_in_weekly_vault(v_mat_k6, c_q_atomic, c_sub_mat914, 'manual', c_admin);
  EXCEPTION WHEN check_violation THEN
    v_res := jsonb_build_object('msg', SQLERRM);
  END;
  IF v_res IS NULL THEN
    RAISE EXCEPTION 'T14 FAIL: yerleşim yazımı beklendiği gibi patlamadı.';
  END IF;

  SELECT count(*) INTO n FROM public.question_vault_memberships WHERE question_id = c_q_atomic;
  IF n <> 0 THEN
    RAISE EXCEPTION 'T14 FAIL: yerleşim patladı ama % üyelik satırı kaldı (yarım kayıt).', n;
  END IF;
  SELECT count(*) INTO n FROM public.weekly_vault_placements WHERE question_id = c_q_atomic;
  IF n <> 0 THEN RAISE EXCEPTION 'T14 FAIL: % yerleşim satırı kaldı.', n; END IF;
  RAISE NOTICE 'T14 PASS: yerleşim hatasında üyelik de geri alındı (yarım kayıt yok).';

  PERFORM public._q171_reset_role();
  ALTER TABLE public.weekly_vault_placements DROP CONSTRAINT _qa171_atomic_check;
  PERFORM public._q171_service_role();

  -- ==========================================================================
  -- T15 UYGUNLUK BAYRAĞI KARAR DÜZEYİNDE
  -- ==========================================================================
  IF public.weekly_subtopic_is_suitable(10::smallint, c_bio, c_sub_bio016, 9) THEN
    RAISE EXCEPTION 'T15 FAIL: BİY.10.1.6 K9 uygun sayıldı.';
  END IF;
  IF public.weekly_subtopic_is_suitable(10::smallint, c_bio, c_sub_bio016, 10) THEN
    RAISE EXCEPTION 'T15 FAIL: BİY.10.1.6 K10 tatili uygun sayıldı.';
  END IF;
  IF NOT public.weekly_subtopic_is_suitable(10::smallint, c_bio, c_sub_bio016, 11) THEN
    RAISE EXCEPTION 'T15 FAIL: BİY.10.1.6 K11 uygun değil sayıldı.';
  END IF;
  IF NOT public.weekly_subtopic_is_suitable(9::smallint, c_mat, c_sub_mat914, 6) THEN
    RAISE EXCEPTION 'T15 FAIL: MAT.9.1.4 K6 uygun değil sayıldı.';
  END IF;
  IF public.weekly_subtopic_is_suitable(9::smallint, c_mat, c_sub_mat914, 5) THEN
    RAISE EXCEPTION 'T15 FAIL: MAT.9.1.4 K5 uygun sayıldı.';
  END IF;
  IF public.weekly_subtopic_is_suitable(9::smallint, c_mat, NULL, 6) THEN
    RAISE EXCEPTION 'T15 FAIL: alt konusu NULL olan kayıt uygun sayıldı (fail-closed değil).';
  END IF;

  v_ctx := public.weekly_subtopic_week_status(10::smallint, c_bio, c_sub_bio016, 10);
  IF v_ctx->>'reason_code' <> 'tatil_haftasinda_yeni_konu'
     OR v_ctx->>'mode' <> 'tatil_tekrari'
     OR v_ctx->>'limit_i' <> '9'
     OR v_ctx->>'required_first_i' <> '10' THEN
    RAISE EXCEPTION 'T15 FAIL: hafta bağlamı kanıtı eksik → %', v_ctx;
  END IF;
  RAISE NOTICE 'T15 PASS: uygunluk kararları ve tatil hafta bağlamı kanıtlandı (K9/K10 hayır, K11 evet).';

  -- ==========================================================================
  -- T16 HAFTALIK SEÇİM PROBE'U (haftalık kasa öğrenci yolu)
  -- ==========================================================================
  SELECT count(*) INTO n
    FROM public.weekly_vault_plan_select_probe(v_mat_k6, c_student)
   WHERE question_id = c_q_mat;
  IF n <> 1 THEN
    RAISE EXCEPTION 'T16 FAIL: uygun yerleşmiş soru haftalık probe''ta görünmüyor.';
  END IF;

  -- (b) Aynı kasa, aynı öğrenci, aynı zorluk; tek fark alt konu uygunluğu:
  --     işlenmiş alt konu (I=1) probe''ta görünür, kapı atlanarak yazılan
  --     BİY.10.1.6 (gereken I=10) görünmez.
  PERFORM public._q171_reset_role();
  INSERT INTO public.weekly_vault_placements
    (vault_id, question_id, subtopic_id, placement_source, placement_status, placed_by, metadata)
  VALUES
    (v_bio_k9, c_q_bio_past, v_sub_past, 'seed', 'active', c_admin, c_fixture),
    (v_bio_k9, c_q_bio016, c_sub_bio016, 'seed', 'active', c_admin,
     c_fixture || '{"notu":"kapi_atlanarak_yazildi"}'::jsonb);
  PERFORM public._q171_service_role();

  SELECT count(*) INTO n
    FROM public.weekly_vault_plan_select_probe(v_bio_k9, c_student)
   WHERE question_id = c_q_bio_past;
  IF n <> 1 THEN
    RAISE EXCEPTION 'T16 FAIL: işlenmiş alt konunun sorusu K9 probe''unda görünmüyor.';
  END IF;

  SELECT count(*) INTO n
    FROM public.weekly_vault_plan_select_probe(v_bio_k9, c_student)
   WHERE question_id = c_q_bio016;
  IF n <> 0 THEN
    RAISE EXCEPTION 'T16 FAIL: uygunsuz alt konu probe''tan öğrenciye sızdı.';
  END IF;
  RAISE NOTICE 'T16 PASS: aynı kasada uygun alt konu göründü; zorla yerleşen erken içerik elendi.';

  -- ==========================================================================
  -- T17 ANTRENMAN SEÇİM YOLU (select_training_questions)
  -- ==========================================================================
  PERFORM public._q171_reset_role();
  INSERT INTO public.question_vault_memberships
    (vault_id, question_id, membership_source, membership_status,
     practice_eligible, competition_eligible, one_v_one_eligible, exam_eligible,
     eligibility_reason, assigned_by, metadata)
  VALUES
    (v_bio_k12, c_q_bio_past, 'manual', 'active', true, false, false, false,
     '{"source_rule":"qa171-fixture"}'::jsonb, c_admin, c_fixture),
    (v_bio_k12, c_q_bio_future, 'manual', 'active', true, false, false, false,
     '{"source_rule":"qa171-fixture"}'::jsonb, c_admin, c_fixture);

  INSERT INTO public.weekly_vault_placements
    (vault_id, question_id, subtopic_id, placement_source, placement_status, placed_by, metadata)
  VALUES
    (v_bio_k12, c_q_bio_past, v_sub_past, 'seed', 'active', c_admin, c_fixture),
    (v_bio_k12, c_q_bio_future, v_sub_future, 'seed', 'active', c_admin, c_fixture);
  PERFORM public._q171_service_role();

  IF NOT public.weekly_subtopic_is_suitable(10::smallint, c_bio, v_sub_past, 12) THEN
    RAISE EXCEPTION 'T17 FAIL: en işlenmiş alt konu K12''de uygun değil sayıldı.';
  END IF;
  IF public.weekly_subtopic_is_suitable(10::smallint, c_bio, v_sub_future, 12) THEN
    RAISE EXCEPTION 'T17 FAIL: en ileri alt konu K12''de uygun sayıldı.';
  END IF;

  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims',
                     json_build_object('role','authenticated','sub', c_student)::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', c_student::text, true);

  v_res := public.select_training_questions(c_bio, 10, NULL, NULL);

  PERFORM public._q171_reset_role();
  PERFORM public._q171_service_role();

  v_ids := coalesce((
    SELECT array_agg((e.v)->>'id')::uuid[]
      FROM jsonb_array_elements(v_res->'questions') AS e(v)
  ), '{}');

  IF NOT (c_q_bio_past = any(v_ids)) THEN
    RAISE EXCEPTION 'T17 FAIL: işlenmiş alt konunun sorusu seçilmedi (dönen=%, ids=%).',
      coalesce(v_res->>'new_count','?'), v_ids;
  END IF;
  IF (c_q_bio_future = any(v_ids)) THEN
    RAISE EXCEPTION 'T17 FAIL: ileri haftanın alt konusunun sorusu öğrenciye verildi.';
  END IF;
  RAISE NOTICE 'T17 PASS: antrenman seçimi işlenmiş alt konuyu verdi, ileri alt konuyu eledi (new_count=%).',
    coalesce(v_res->>'new_count','?');

  -- ==========================================================================
  -- T18 PREVIEW DÖNÜŞ-TİPİ GEÇİŞİ (DROP/CREATE kalıbı) — REGRESYON
  -- ==========================================================================
  -- Kök neden (QA zinciri 171): Postgres CREATE OR REPLACE ile dönüş tipini
  -- değiştirmeye izin VERMEZ; taslak döneminden kalma farklı dönüş tipli
  -- weekly_vault_plan_preview(uuid) varsa CREATE "cannot change return type"
  -- ile patlar ve zincir durur. 171 bu nesneyi artık DROP/CREATE kalıbıyla
  -- geçirir ve FINAL_171 (1b) dönüş şeklini kenetler. Bu test kök nedeni ve
  -- şifa kalıbını kendi transaction'ında simüle eder; sondaki ROLLBACK canlı
  -- nesneyi geri getirir.
  PERFORM public._q171_reset_role();

  -- (a) Canlı nesne dönüş şekli: 10 kolonlu TABLE — güvenilir kontrol:
  --     pg_get_function_result()'ın TAM TABLE(...) sözleşmesi birebir
  --     (FINAL_171 1b ile aynı; isim+tip+sıra tek kesin kaynakta).
  --     KATALOG GERÇEĞİ (ölçümler): TABLE kolonları proargmodes'ta 't'
  --     modundadır ({i, t×10}); proallargtypes GİRİŞ argümanını (uuid) ilk
  --     eleman olarak içerir (11 eleman). Bu iki gerçek ayrıca doğrulanır.
  SELECT p.proretset,
         p.prorettype = 'record'::regtype,
         array_length(p.proallargtypes, 1),
         p.proallargtypes[1] = 'uuid'::regtype,
         pg_get_function_result(p.oid)
    INTO v_retset, v_is_record, v_all_len, v_in_first_uuid, v_result
    FROM pg_proc p
   WHERE p.oid = to_regprocedure('public.weekly_vault_plan_preview(uuid)');

  IF v_retset IS DISTINCT FROM TRUE
     OR v_is_record IS DISTINCT FROM TRUE
     OR v_all_len IS DISTINCT FROM 11
     OR v_in_first_uuid IS DISTINCT FROM TRUE
     OR v_result IS DISTINCT FROM
        'TABLE(vault_id uuid, vault_code text, plan_status text, version_no integer, alt_konu_id uuid, ad text, hedef integer, yerlesen bigint, eksik bigint, not_ text)'
  THEN
    RAISE EXCEPTION 'T18 FAIL: canlı preview dönüş şekli beklenen TABLE sözleşmesi değil (retset=%, record=%, all_len=%, in_first_uuid=%, result=%).',
      v_retset, v_is_record, v_all_len, v_in_first_uuid, v_result;
  END IF;

  -- (b) Sürüklenme simülasyonu: eski taslak imzası (RETURNS jsonb) enjekte et.
  DROP FUNCTION public.weekly_vault_plan_preview(uuid);
  CREATE FUNCTION public.weekly_vault_plan_preview(uuid)
  RETURNS jsonb LANGUAGE sql AS $t18_legacy$ SELECT '{}'::jsonb $t18_legacy$;

  -- Güvenilir kontrol jsonb stub'ı REDDETMELİ (FINAL_171 1b aynı koşullar:
  -- retset=false, record=false, result='jsonb' → kenet hiçbir koşulda geçmez).
  SELECT p.proretset,
         p.prorettype = 'record'::regtype,
         pg_get_function_result(p.oid)
    INTO v_retset, v_is_record, v_result
    FROM pg_proc p
   WHERE p.oid = to_regprocedure('public.weekly_vault_plan_preview(uuid)');

  IF v_retset IS DISTINCT FROM FALSE
     OR v_is_record IS DISTINCT FROM FALSE
     OR v_result IS DISTINCT FROM 'jsonb'
  THEN
    RAISE EXCEPTION 'T18 FAIL: jsonb stub tek-değerli dönüş olarak görünmedi (retset=%, record=%, result=%) — kontrol semantiği bozuk.',
      v_retset, v_is_record, v_result;
  END IF;

  -- Naif CREATE OR REPLACE aynı imzada tip değiştiremez (kök neden kanıtı).
  BEGIN
    CREATE OR REPLACE FUNCTION public.weekly_vault_plan_preview(uuid)
    RETURNS TABLE (vault_id uuid, vault_code text, plan_status text,
                   version_no integer, alt_konu_id uuid, ad text,
                   hedef integer, yerlesen bigint, eksik bigint, not_ text)
    LANGUAGE sql AS $t18_naive$
      SELECT NULL::uuid, NULL::text, NULL::text, NULL::integer, NULL::uuid,
             NULL::text, NULL::integer, NULL::bigint, NULL::bigint, NULL::text
    $t18_naive$;
    v_drift_msg := NULL;
  EXCEPTION WHEN OTHERS THEN
    v_drift_msg := SQLERRM;
  END;

  IF v_drift_msg IS NULL THEN
    RAISE EXCEPTION 'T18 FAIL: dönüş tipi değişimi engellenmedi — kök neden kanıtı geçersiz.';
  END IF;
  IF v_drift_msg NOT ILIKE '%change return type%'
     AND v_drift_msg NOT ILIKE '%dönüş tipi%'
  THEN
    RAISE EXCEPTION 'T18 FAIL: beklenmeyen hata: %', v_drift_msg;
  END IF;

  -- (c) Şifa kalıbı (171'in taşıdığı geçiş): DROP IF EXISTS + CREATE OR REPLACE.
  DROP FUNCTION IF EXISTS public.weekly_vault_plan_preview(uuid);
  CREATE OR REPLACE FUNCTION public.weekly_vault_plan_preview(uuid)
  RETURNS TABLE (vault_id uuid, vault_code text, plan_status text,
                 version_no integer, alt_konu_id uuid, ad text,
                 hedef integer, yerlesen bigint, eksik bigint, not_ text)
  LANGUAGE sql AS $t18_healed$
    SELECT NULL::uuid, NULL::text, NULL::text, NULL::integer, NULL::uuid,
           NULL::text, NULL::integer, NULL::bigint, NULL::bigint, NULL::text
  $t18_healed$;

  -- (d) Geçişten sonra şekil keneti yine geçmeli (canlı nesne ROLLBACK'le dönecek).
  --     Aynı güvenilir kontrol (pg_get_function_result tam TABLE sözleşmesi);
  --     katalog gerçeği stub için de geçerlidir: proallargtypes girişle başlar
  --     (giriş adı isimsiz olabilir; tip sırası ve tam sözleşme aynıdır).
  SELECT p.proretset,
         p.prorettype = 'record'::regtype,
         array_length(p.proallargtypes, 1),
         p.proallargtypes[1] = 'uuid'::regtype,
         pg_get_function_result(p.oid)
    INTO v_retset, v_is_record, v_all_len, v_in_first_uuid, v_result
    FROM pg_proc p
   WHERE p.oid = to_regprocedure('public.weekly_vault_plan_preview(uuid)');

  IF v_retset IS DISTINCT FROM TRUE
     OR v_is_record IS DISTINCT FROM TRUE
     OR v_all_len IS DISTINCT FROM 11
     OR v_in_first_uuid IS DISTINCT FROM TRUE
     OR v_result IS DISTINCT FROM
        'TABLE(vault_id uuid, vault_code text, plan_status text, version_no integer, alt_konu_id uuid, ad text, hedef integer, yerlesen bigint, eksik bigint, not_ text)'
  THEN
    RAISE EXCEPTION 'T18 FAIL: DROP/CREATE geçişi beklenen TABLE sözleşmesini kuramadı (retset=%, record=%, all_len=%, in_first_uuid=%, result=%).',
      v_retset, v_is_record, v_all_len, v_in_first_uuid, v_result;
  END IF;
  RAISE NOTICE 'T18 PASS: naif CREATE OR REPLACE dönüş tipini değiştiremedi (kök neden); DROP/CREATE kalıbı sürüklenmiş imzayı beklenen TABLE''a geçirdi.';

  -- ==========================================================================
  -- T19 PRIVATE YAZICI/KAPI ACL KATMANLAMA REGRESYONU (171 + 199 sözleşmesi)
  -- ==========================================================================
  -- Doğru sözleşme (zincir gerçeği — birebir regprocedure kimlikleriyle):
  --   * private.weekly_placement_gate(uuid,uuid,uuid) — 171 KAPALI tutar:
  --     anon da authenticated da EXECUTE alamaz (panel, private kapıyı
  --     SECURITY DEFINER public sarmalayıcı arkasından görür; 199 bunu
  --     hiçbir aşamada açmaz).
  --   * private.place_question_in_weekly_vault(uuid,uuid,uuid,text,uuid) —
  --     anon KAPALI (FINAL_171 ve FINAL_199 birlikte yasaklar);
  --     authenticated AÇIK: zincirin SONRAKİ adımı 199'un KASITLI ikinci
  --     171c GRANT'idir (INVOKER public sarmalayıcının gövdesi çağıran
  --     rolle koşar; FINAL_199 assert eder; A3 E2E doğrular). Eski T19 bu
  --     dalı 171-dönemi gerçeğiyle kıyaslıyordu → yanlış FAIL (199
  --     sözleşmesi regresyonu olarak düzeltildi).
  --   * service_role ve public wrapper erişimleri aynen korunur (b).
  PERFORM public._q171_reset_role();

  -- (a1) Private kapı: her iki istemci rolü de kapalı olmalı.
  IF has_function_privilege('authenticated','private.weekly_placement_gate(uuid,uuid,uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'T19 FAIL: private kapı authenticated''e açık (171 kapanışı bozuk).';
  END IF;
  IF has_function_privilege('anon','private.weekly_placement_gate(uuid,uuid,uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'T19 FAIL: private kapı anon''a açık (171 kapanışı bozuk).';
  END IF;

  -- (a2) Private yazıcı: anon kapalı; authenticated = 199 sözleşmesi (açık).
  IF has_function_privilege('anon','private.place_question_in_weekly_vault(uuid,uuid,uuid,text,uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'T19 FAIL: private yazıcı anon''a açık (FINAL_171 ve FINAL_199 bunu yasaklar).';
  END IF;
  IF NOT has_function_privilege('authenticated','private.place_question_in_weekly_vault(uuid,uuid,uuid,text,uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'T19 FAIL: private yazıcıda authenticated EXECUTE yok — 199 zinciri kırık (panel yazma yolu ve A3 kırılır).';
  END IF;
  RAISE NOTICE 'T19 PASS (a): kapı kapalı (anon+authenticated); yazıcı anon''a kapalı, authenticated 199 sözleşmesiyle açık.';

  -- (b) Statik matris: service_role erişimi + public wrapper GRANT'ları tam.
  IF NOT (has_function_privilege('service_role','private.place_question_in_weekly_vault(uuid,uuid,uuid,text,uuid)','EXECUTE')
          AND has_function_privilege('service_role','private.weekly_placement_gate(uuid,uuid,uuid)','EXECUTE')
          AND has_function_privilege('authenticated','public.place_question_in_weekly_vault(uuid,uuid,uuid,text,uuid)','EXECUTE')
          AND has_function_privilege('service_role','public.place_question_in_weekly_vault(uuid,uuid,uuid,text,uuid)','EXECUTE')
          AND NOT has_function_privilege('anon','public.place_question_in_weekly_vault(uuid,uuid,uuid,text,uuid)','EXECUTE'))
  THEN
    RAISE EXCEPTION 'T19 FAIL: beklenen EXECUTE matrisi bozuk (service_role / public wrapper GRANT''ları).';
  END IF;

  -- (c) Runtime (authenticated oturumu).
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims',
                     json_build_object('role','authenticated','sub', c_student)::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', c_student::text, true);

  -- (c1) Private KAPI'ya doğrudan çağrı nesne-ACL redi VERMELİ
  --      (171 kapanışının canlı kanıtı).
  BEGIN
    PERFORM private.weekly_placement_gate(
      '171e171e-9000-4000-8000-0000000000ff'::uuid,
      '171e171e-9000-4000-8000-0000000000fe'::uuid,
      NULL);
    RAISE EXCEPTION 'T19 FAIL: authenticated private kapıyı doğrudan çalıştırdı (REVOKE çalışmıyor).';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM NOT LIKE '%permission denied%' THEN
      RAISE EXCEPTION 'T19 FAIL: kapıda beklenmeyen yetki hatası (ACL redi değil): %', SQLERRM;
    END IF;
  END;

  -- (c2) Private YAZICI'ya doğrudan çağrı İÇ KAPIYA ULAŞMALI —
  --      'permission denied' DÖNMEMELİ (199'un authenticated EXECUTE'u
  --      canlı; A3 semantiği). Nesne-ACL redi = 199 sözleşmesi kırık.
  --      Yetkisiz aktörün YAZIM redisi beklenen sonuçtur (yazım kararının
  --      kendisi T08–T12'nin işidir; burada ölçülen yalnız ACL zinciri).
  BEGIN
    PERFORM private.place_question_in_weekly_vault(
      '171e171e-9000-4000-8000-0000000000ff'::uuid,
      '171e171e-9000-4000-8000-0000000000fe'::uuid,
      NULL, 'manual', c_student);
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%permission denied%' THEN
      RAISE EXCEPTION 'T19 FAIL: private yazıcıda nesne-ACL redi — 199 zinciri kırık: %', SQLERRM;
    END IF;
  END;
  RAISE NOTICE 'T19 PASS (c): kapı permission denied veriyor; yazıcı 199 EXECUTE ile iç kapıya ulaşıyor.';

  -- (d) Runtime: public sarmalayıcı A3 semantiğiyle iç kapıya ULAŞMALI —
  --     "permission denied" gelirse wrapper/GRANT zinciri kopuktur. İç
  --     fail-closed redler bilinçli olarak BAŞARILI sayılır: yetkisiz
  --     (admin olmayan) oturumun REDDEDİLMESİ beklenen davranıştır; burada
  --     ölçülen şey ACL zinciridir, kararın kendisi değil. WHEN OTHERS +
  --     'permission denied' denetimi A3 sözleşmesinin birebir aynıdır.
  --     Kabul geri dönmesi bayrakla dışarıda yakalanır ki FAIL kendi
  --     raise'ı handler'a düşmesin.
  v_acl_ok := false;
  BEGIN
    PERFORM public.place_question_in_weekly_vault(
      '171e171e-9000-4000-8000-0000000000ff'::uuid,
      '171e171e-9000-4000-8000-0000000000fe'::uuid,
      NULL, 'manual', c_student);
    v_acl_ok := true;
  EXCEPTION WHEN OTHERS THEN
    -- A3 sözleşmesi birebir: tek yasak nesne-ACL redi; iç kapı/content
    -- redleri (42501/P0001/diğer) GRANT zincirinin TAM olduğunun kanıtıdır.
    IF SQLERRM LIKE '%permission denied%' THEN
      RAISE EXCEPTION 'T19 FAIL: public sarmalayıcı nesne-ACL redi verdi (DEFINER/GRANT zinciri kopuk): %', SQLERRM;
    END IF;
  END;

  IF v_acl_ok THEN
    RAISE EXCEPTION 'T19 FAIL: yetkisiz (admin olmayan) oturum yerleşim kabulü aldı — fail-closed iç kontroller bozuk.';
  END IF;
  RAISE NOTICE 'T19 PASS: kapı istemci rollerine kapalı; yazıcı anon''a kapalı + authenticated 199 sözleşmesi açık; kapı permission denied, yazıcı/public wrapper iç kapıya ulaştı.';

  PERFORM public._q171_reset_role();

  RAISE NOTICE '================================================================';
  RAISE NOTICE 'QA171 KABUL TAKIMI: 19 test geçti (işlemler ROLLBACK ediliyor).';
  RAISE NOTICE '================================================================';
END
$qa171$;

ROLLBACK;
