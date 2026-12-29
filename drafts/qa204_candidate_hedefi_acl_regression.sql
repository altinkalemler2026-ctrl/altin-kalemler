-- ============================================================================
-- qa204_candidate_hedefi_acl_regression.sql — AK-12 (204) anon-sızıntısı regresyonu
-- Yalnız TEST DB (supabase_db_akrev). TEK transaction; sonda ROLLBACK — iz bırakmaz.
--
-- Kök neden (QA zinciri FINAL_204 "anon sızıntısı"): 178 fonksiyonu
-- GRANT/REVOKE'süz yarattı → EXECUTE doğuştan PUBLIC; anon PUBLIC üyeliğiyle
-- daima yetkiliydi. 196 ALTER DEFAULT PRIVILEGES'i retroaktif değil, nesne
-- süpürmesi TABLE kapsamlı. 204 artık tek nesne için idempotent
-- REVOKE ... FROM PUBLIC, anon + açık GRANT (authenticated, service_role)
-- uyguluyor; FINAL_204 anon + service_role + PUBLIC-entry assert'leri ile
-- kenetli (kontrol gevşetilmedi, sertleşti).
--
-- Kapsanan sözleşmeler (yalnız 204 nesnesi; blanket işlem YOK)
--   R204-1  Rol matrisi: anon YOK · authenticated VAR · service_role VAR
--   R204-2  PUBLIC ACL entry'si kapalı (aclexplode'da PUBLIC → grantee
--           = 0::oid; NULL DEĞİL — R204-3 QA ölçümüyle düzeltildi)
--   R204-3  Drift enjeksiyonu: GRANT TO PUBLIC ile sızıntı geri gelir ve
--           tespit predicatesi ATEŞLENİR; migration'ın idempotent REVOKE
--           satırı drift'i kapatır, authenticated/service_role ayrı ACL
--           entry'leri zarar görmez. (Tümü tx içi; ROLLBACK geri alır.)
--
-- Koşum (204 uygulanmış bir QA zinciri üzerinde):
--   docker exec -i supabase_db_akrev psql -U postgres -d postgres \
--     -v ON_ERROR_STOP=1 -f - < drafts/qa204_candidate_hedefi_acl_regression.sql
-- ============================================================================
\set ON_ERROR_STOP on
BEGIN;

DO $qa204$
DECLARE
  -- regprocedure tipi: has_function_privilege overload çözümlemesi text
  -- argümanla çalışmaz (text→regprocedure implicit cast yok).
  c_foid constant regprocedure := 'public.admin_candidate_vault_hedefi(uuid)'::regprocedure;
  v_pub  integer;
BEGIN
  -- R204-1 — Rol matrisi (has_function_privilege ile kesin tespit) ----------
  IF has_function_privilege('anon', c_foid, 'EXECUTE') THEN
    RAISE EXCEPTION 'R204-1 FAIL: anon hâlâ EXECUTE yetkili (sızıntı devam ediyor).';
  END IF;
  IF NOT has_function_privilege('authenticated', c_foid, 'EXECUTE') THEN
    RAISE EXCEPTION 'R204-1 FAIL: authenticated EXECUTE zinciri eksik.';
  END IF;
  IF NOT has_function_privilege('service_role', c_foid, 'EXECUTE') THEN
    RAISE EXCEPTION 'R204-1 FAIL: service_role EXECUTE sözleşmesi eksik.';
  END IF;
  RAISE NOTICE 'R204-1 PASS → anon YOK / authenticated VAR / service_role VAR';

  -- R204-2 — PUBLIC entry'si bazında sızıntı yokluğu ------------------------
  SELECT count(*) INTO v_pub
    FROM pg_proc p, aclexplode(p.proacl) AS e
   WHERE p.oid = 'public.admin_candidate_vault_hedefi(uuid)'::regprocedure
     AND e.privilege_type = 'EXECUTE'
     AND e.grantee = 0::oid;
  IF v_pub <> 0 THEN
    RAISE EXCEPTION 'R204-2 FAIL: ACL''de PUBLIC EXECUTE entry''si duruyor (% adet).', v_pub;
  END IF;
  RAISE NOTICE 'R204-2 PASS → PUBLIC EXECUTE entry''si yok (grantee = 0::oid → 0)';

  -- R204-3a — Drift enjeksiyonu: tespit predicatesi ateşlenmeli -------------
  GRANT EXECUTE ON FUNCTION public.admin_candidate_vault_hedefi(uuid) TO PUBLIC;

  IF NOT has_function_privilege('anon', c_foid, 'EXECUTE') THEN
    RAISE EXCEPTION 'R204-3 FAIL: GRANT TO PUBLIC anon''u yetkili yapmadı — tespit predicatesi ölü.';
  END IF;
  SELECT count(*) INTO v_pub
    FROM pg_proc p, aclexplode(p.proacl) AS e
   WHERE p.oid = 'public.admin_candidate_vault_hedefi(uuid)'::regprocedure
     AND e.privilege_type = 'EXECUTE'
     AND e.grantee = 0::oid;
  IF v_pub = 0 THEN
    RAISE EXCEPTION 'R204-3 FAIL: drift enjekte edildi ama PUBLIC entry sayılmadı.';
  END IF;
  RAISE NOTICE 'R204-3a PASS → drift enjekte: anon=TRUE, PUBLIC entry=% — FINAL_204 tam bu durumda durmalı', v_pub;

  -- R204-3b — Migration 204'ün idempotent REVOKE satırı (birebir) şifalar ---
  REVOKE EXECUTE
    ON FUNCTION public.admin_candidate_vault_hedefi(uuid)
    FROM PUBLIC, anon;

  IF has_function_privilege('anon', c_foid, 'EXECUTE') THEN
    RAISE EXCEPTION 'R204-3 FAIL: idempotent REVOKE drift''i kapatmadı.';
  END IF;
  SELECT count(*) INTO v_pub
    FROM pg_proc p, aclexplode(p.proacl) AS e
   WHERE p.oid = 'public.admin_candidate_vault_hedefi(uuid)'::regprocedure
     AND e.privilege_type = 'EXECUTE'
     AND e.grantee = 0::oid;
  IF v_pub <> 0 THEN
    RAISE EXCEPTION 'R204-3 FAIL: REVOKE sonrası PUBLIC entry''si hâlâ % adet.', v_pub;
  END IF;
  IF NOT has_function_privilege('authenticated', c_foid, 'EXECUTE')
     OR NOT has_function_privilege('service_role', c_foid, 'EXECUTE')
  THEN
    RAISE EXCEPTION 'R204-3 FAIL: PUBLIC REVOKE authenticated/service_role haklarını da götürdü (ACL entry ayrımı bozuk).';
  END IF;
  RAISE NOTICE 'R204-3b PASS → idempotent REVOKE drift''i kapattı; authenticated/service_role entry''leri sağlam.';

  RAISE NOTICE '================================================================';
  RAISE NOTICE 'QA204 ACL REGRESYONU: R204-1..3 geçti (işlemler ROLLBACK ediliyor).';
  RAISE NOTICE '================================================================';
END
$qa204$;

ROLLBACK;
