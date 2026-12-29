-- ============================================================================
-- 204_candidate_vault_hedefi_authenticated_grant.sql
-- AK-12 — 178'in HIÇ YAZILMAMIŞ GRANT/history bölümü (199'un 171 için
-- kapattığı sınıfın birebir benzeri)
-- ============================================================================
-- BULGU (AK-12 taraması, 2026-12-28):
--   178_candidate_kasa_hedefi.sql yalnız CREATE FUNCTION içerir; dosyada
--   GRANT/REVOKE, history INSERT ve FINAL assert YOK. 157 tablo/sequence
--   default'larını kesiyor, 196 FUNCTIONS default REVOKE'unu 196'dan
--   SONRA oluşturulan fonksiyonlar için kuruyor — yani 178'in panel
--   (authenticated) erişilebilirliği zincir sırasına ve ortam damgasına
--   bırakılmış, TANIMSIZ durumda. Toplu kasa aktarım paneli önizleme adımında
--   bu çözümleyiciyi çağırır; hak yoksa 42501 ile toplu akış baştan kilitlenir
--   (199'un 171 için bellediği "permission denied for function" bulgusunun
--   ikinci örneği).
--
-- DÜZELTME: Yalnız eksik EXECUTE grant'ı + history satırı + FINAL assert.
--   Fonksiyon gövdesine ve iç yetki kapılarına (ai.manage ∨
--   questions.approve) dokunulmaz — bu migration kapıya YÜRÜME hakkı
--   vermez, kapı fail-closed durur.
--
-- GEREKÇE (append-only): uygulanmış 178 dosyası değiştirilmez.
--
-- EK BULGU (2026-12-29, QA zinciri FINAL_204 "anon sızıntısı"):
--   178 fonksiyonu GRANT/REVOKE'suz yarattığı için EXECUTE doğuştan PUBLIC'e
--   verilidir ve anon PUBLIC üyeliğiyle daima EXECUTE yetkili olmuştur
--   (has_function_privilege('anon', ...) = true; ACL entry'si PUBLIC →
--   aclexplode grantee = 0::oid — QA ölçümü: aclexplode, PUBLIC girişini
--   NULL değil ACL_ID_PUBLIC = OID 0 olarak döndürür). 196'nın ALTER DEFAULT
--   PRIVILEGES'i yalnız
--   196 SONRASI yaratılan nesnelere etkilidir, nesne süpürmesi TABLE
--   kapsamlıdır; dolayısıyla eski tarihli (178<196) bu fonksiyonda sızıntı
--   yaşamaya devam etti ve FINAL_204 (2) fail-closed zinciri durdurdu.
--   Düzeltme KAPSAMLI: yalnız bu tek nesne için idempotent REVOKE; blanket
--   işlem yok. PUBLIC revoke'u service_role'ün devraldığı hakkı da götürdüğü
--   için service_role aşağıda açıkça GRANT'lanır (sözleşme korunur) ve
--   FINAL_204'e service_role assert'i eklenir (kontrol gevşetilmez, sertleşir).
--
-- ROLLBACK (yalnız 204'ün EKLEDİĞİ haklar; PUBLIC/anon REVOKE'u güvenlik
-- düzeltmesidir, bilerek geri alınmaz):
--   REVOKE EXECUTE ON FUNCTION public.admin_candidate_vault_hedefi(uuid) FROM authenticated, service_role;
--   DELETE FROM supabase_migrations.schema_migrations WHERE version='204';
-- ============================================================================

BEGIN;

DO $guard$
DECLARE v_max int;
BEGIN
  SELECT max(version::int) INTO v_max
    FROM supabase_migrations.schema_migrations;

  IF v_max IS NULL OR v_max <> 203 THEN
    RAISE EXCEPTION 'GUARD_204: taban migration 203 degil (max=%).', v_max;
  END IF;

  IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations
              WHERE version = '204') THEN
    RAISE EXCEPTION 'GUARD_204: 204 kaydı zaten var.';
  END IF;

  IF to_regprocedure('public.admin_candidate_vault_hedefi(uuid)') IS NULL THEN
    RAISE EXCEPTION 'GUARD_204: 178 çözümleyicisi yok (178 öncelikli).';
  END IF;
END
$guard$;

-- Idempotent ACL temizliği (2026-12-29, QA FINAL_204): PUBLIC'ten devralan
-- anon hakkını keser; var olmayan haktan REVOKE sessizdir. Kapsam yalnız
-- 204'ün nesnesi — başka nesneye dokunulmaz.
REVOKE EXECUTE
  ON FUNCTION public.admin_candidate_vault_hedefi(uuid)
  FROM PUBLIC, anon;

-- PUBLIC revoke service_role'ün devraldığı hakkı da götürür; sözleşme
-- gereği açık GRANT ile geri kurulur (authenticated zaten sözleşmeydi).
GRANT EXECUTE
  ON FUNCTION public.admin_candidate_vault_hedefi(uuid)
  TO authenticated, service_role;

INSERT INTO supabase_migrations.schema_migrations (version, name, statements)
SELECT '204', '204_candidate_vault_hedefi_authenticated_grant', NULL
 WHERE NOT EXISTS (
   SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '204'
 );

DO $final$
BEGIN
  IF NOT has_function_privilege('authenticated',
       'public.admin_candidate_vault_hedefi(uuid)', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'FINAL_204: authenticated EXECUTE zinciri kurulmadı.';
  END IF;

  IF has_function_privilege('anon',
       'public.admin_candidate_vault_hedefi(uuid)', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'FINAL_204: anon sızıntısı.';
  END IF;

  -- PUBLIC revoke'un service_role sözleşmesine etkisi doğrulanır (sertleştirme).
  IF NOT has_function_privilege('service_role',
       'public.admin_candidate_vault_hedefi(uuid)', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'FINAL_204: service_role EXECUTE sözleşmesi kayboldu (PUBLIC revoke yan etkisi).';
  END IF;

  -- Sızıntı yalnız rol bazında değil, ACL entry'si bazında da kapalı olmalı:
  -- PUBLIC'ten devralma sıfır EXECUTE vermeli. PUBLIC girişinin grantee'si
  -- aclexplode'da 0::oid'dir (NULL DEĞİL — QA R204-3 ölçümü).
  IF EXISTS (SELECT 1
               FROM pg_proc p, aclexplode(p.proacl) AS e
              WHERE p.oid = 'public.admin_candidate_vault_hedefi(uuid)'::regprocedure
                AND e.privilege_type = 'EXECUTE'
                AND e.grantee = 0::oid)
  THEN
    RAISE EXCEPTION 'FINAL_204: fonksiyon ACL''sinde PUBLIC EXECUTE entry''si duruyor.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='204') THEN
    RAISE EXCEPTION 'FINAL_204: history kaydı yok.';
  END IF;

  RAISE NOTICE 'KASAHEDAF_204 OK: 178 panel okuma yolu (authenticated EXECUTE) + history tamam';
END
$final$;

COMMIT;
