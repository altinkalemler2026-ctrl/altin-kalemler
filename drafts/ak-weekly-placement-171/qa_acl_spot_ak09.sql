-- ============================================================================
-- qa_acl_spot_ak09.sql — AK-09 entegrasyon yüzeyi RLS/ACL nokta denetimi
-- Yalnız TEST DB; TEK transaction, sonda ROLLBACK — iz bırakmaz.
--
-- A0  196 hedefi: human_review_assignments sıfır-istemci-hakkı
-- A1  196 varsayılan damgası: supabase_admin'in YENİ tablosu anon'a doğuştan kapalı
-- A2  173-aday GRANT'ı: candidate_correction_requests authenticated SELECT
--     (yetki VAR, RLS kapalı → 0 satır; 42501 YOK)
-- A3  171c (gömülü) GRANT: place_question_in_weekly_vault authenticated'te
--     yetki hatası DEĞİL, içerik redi döner
-- A4  197: select_training_questions anon EXECUTE redi (42501)
-- A5  168: human_review_assignments anon SELECT redi (yetki katmanı, RLS öncesi)
-- A6  198: admin_set_expert_solution_time anon EXECUTE redi
-- ============================================================================
\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION public._ak09_expect_denied(p_call text, p_case text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE msg text;
BEGIN
  BEGIN
    EXECUTE p_call;
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE '% PASS → 42501 permission denied', p_case;
    RETURN;
  END;
  RAISE EXCEPTION '% FAIL: 42501 beklenirken red gelmedi', p_case;
END $$;

DO $spot$
DECLARE
  c_student constant uuid := '17fd17fd-0000-4000-8000-0000000000d1';
  v_n       integer;
  r         jsonb;
BEGIN
  -- A0: 196 hedef durumu
  IF has_table_privilege('anon','public.human_review_assignments','SELECT')
     OR has_table_privilege('authenticated','public.human_review_assignments','INSERT')
     OR has_table_privilege('public','public.human_review_assignments','TRUNCATE')
  THEN
    RAISE EXCEPTION 'A0 FAIL: human_review_assignments ACL sızıntısı';
  END IF;
  RAISE NOTICE 'A0 PASS → human_review_assignments sıfır-istemci-hakkı (anon/authenticated/public)';

  -- A1: 196 ALTER DEFAULT PRIVILEGES canlı kanıtı (rollback-transaction içi tablo)
  CREATE TABLE public._ak09_default_stamp_probe (id int);
  IF has_table_privilege('anon','public._ak09_default_stamp_probe','SELECT')
     OR has_table_privilege('authenticated','public._ak09_default_stamp_probe','SELECT')
  THEN
    RAISE EXCEPTION 'A1 FAIL: yeni tablo anon/authenticated''a doğuştan açık';
  END IF;
  RAISE NOTICE 'A1 PASS → supabase_admin varsayılan damgası kesik (yeni tablo kapalı doğdu)';

  -- auth.users'a test öğrencisi (süper kullanıcıyla)
  INSERT INTO auth.users (id, email) VALUES (c_student, 'ak09-spot@test.local');

  -- A2: authenticated SELECT yetkisi VAR, RLS satırları kapatıyor
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims',
    json_build_object('role','authenticated','sub',c_student::text)::text, true);
  EXECUTE 'SELECT count(*) FROM public.candidate_correction_requests' INTO v_n;
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  RAISE NOTICE 'A2 PASS → candidate_correction_requests authenticated SELECT: % satır (42501 yok, RLS kapalı)', v_n;

  -- A3: yerleştirme yazıcısı authenticated'e AÇIK (171c gömülü) —
  -- yok kasa ile çağıran İÇERİK redi almalı, yetki redi DEĞİL
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims',
    json_build_object('role','authenticated','sub',c_student::text)::text, true);
  BEGIN
    r := public.place_question_in_weekly_vault(
      '17fd17fd-0000-4000-8000-0000000000ff'::uuid,
      '17fd17fd-0000-4000-8000-0000000000fe'::uuid,
      NULL, 'manual', c_student);
    RAISE NOTICE 'A3 PASS → auth kapısı geçti (içerik yanıtı: %)', coalesce(r->>'status','?');
  EXCEPTION WHEN OTHERS THEN
    -- NESNE-SEVİYESİ ret ('permission denied for function …') = ACL zinciri
    -- bozuk (171c bulgusu). İç fail-closed kapı ("Admin permission
    -- required." — 42501 ile raise edilir) veya içerik redi = GRANT zinciri
    -- TAM; öğrenci zaten admin değil, ret beklenen davranıştır.
    IF SQLERRM LIKE '%permission denied%' THEN
      RAISE EXCEPTION 'A3 FAIL: nesne-ACL redi → %', SQLERRM;
    END IF;
    RAISE NOTICE 'A3 PASS → GRANT zinciri tam; iç kapı/content redi: %', SQLERRM;
  END;
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);

  -- A4/A5/A6: fail-closed redler
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
  PERFORM public._ak09_expect_denied(
    'SELECT public.select_training_questions(''430903f3-527e-4e12-b7e8-ac0afdb784aa''::uuid, 12, NULL, NULL)', 'A4');
  PERFORM public._ak09_expect_denied(
    'SELECT count(*) FROM public.human_review_assignments', 'A5');
  PERFORM public._ak09_expect_denied(
    'SELECT public.admin_set_expert_solution_time(''17fd17fd-0000-4000-8000-0000000000fe''::uuid, 60)', 'A6');
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);

  RAISE NOTICE 'AK09 ACL SPOT: A0-A6 geçti (ROLLBACK).';
END
$spot$;

ROLLBACK;
