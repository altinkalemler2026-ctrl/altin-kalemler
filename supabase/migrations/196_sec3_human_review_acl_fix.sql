-- ============================================================================
-- 196_sec3_human_review_acl_fix.sql
-- AK-08 SEC-3: 168 TABLE ACL SIZINTISI KAPATMA (SEC-1/1b/2 ailesi devamı)
-- ============================================================================
-- BULGU (AK-08 zincir doğrulamasında ölçüldü):
--   public.human_review_assignments (168) üzerinde anon VE authenticated
--   SELECT/INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER hakları taşıyor.
--   168'in kendi sözleşmesi tabloyu "bilinçli olarak politika YOK — tüm
--   erişim SECURITY DEFINER RPC iç denetimlerinden geçer" diye tanımlar
--   (168:102-104). Haklar 168'in GRANT'larından değil, migration'ı uygulayan
--   rolün ALTER DEFAULT PRIVILEGES'ünden miras alındı: zinciri supabase_admin
--   uyguladığında 157/025 yalnız FOR ROLE postgres varsayılanlarını
--   sertleştirdiği için supabase_admin'in anonim/authenticated'a ALL veren
--   varsayılanları yeni tabloya damgasını bastı.
--   (postgres-sahipli yığında aynı tablo sıfız-haklıdır; bu migration her iki
--   ortamda da aynı hedef durumu kurar — REVOKE var olmayan haktan hata
--   vermez, idempotent.)
--
-- ETKİ:
--   * anon TRUNCATE = RLS'i bypas eden dos-of-hizmet yüzeyi; DELETE/UPDATE
--     politika olmadığı için satır göremez ama TRIGGER/REFERENCES tablo
--     sözleşmesine dışarıdan bağlanma davetidir. 158 FINAL_158 matrisi
--     ("anon hak kirligi = 0") ancak bu kapatmayla yeniden doğru olur.
--   * RLS durumu DEĞİŞMEZ: relrowsecurity=true + SIFIR politika korunur.
--   * service_role'e yeni hak VERİLMEZ (main yığındaki 168 hedef durumu
--     budur; definer RPC'ler sahip yetkisiyle koşar).
--
-- KORUNANLAR: 168 RPC'leri, tetikleri, indeksleri, RLS bayrağı; hiçbir DML.
-- ROLLBACK: tablo ACL'si yalnız geri vererek (REVOKE'un tersi GRANT) alınır;
--   güvenlik düzeltmesi olduğu için ROLLBACK önerilmez. history 196 silinir.
-- ============================================================================

BEGIN;

DO $guard$
DECLARE v_max int;
BEGIN
  SELECT max(version::int) INTO v_max
    FROM supabase_migrations.schema_migrations;

  IF v_max IS NULL OR v_max <> 195 THEN
    RAISE EXCEPTION 'GUARD_196: taban migration 195 degil (max=%).', v_max;
  END IF;

  IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations
              WHERE version = '196') THEN
    RAISE EXCEPTION 'GUARD_196: 196 kaydi zaten var.';
  END IF;

  IF to_regclass('public.human_review_assignments') IS NULL THEN
    RAISE EXCEPTION 'GUARD_196: 168 tablosu yok — zincir bozuk.';
  END IF;
END
$guard$;

-- Hedef durum: sıfır istemci hakkı (var olmayan haktan REVOKE sessizdir).
REVOKE ALL ON TABLE public.human_review_assignments FROM public, anon, authenticated;

-- Varsayılan hak damgasını geleceğe karşı da kes (yalnız bu tablo değil,
-- 168 sonrası oluşturulabilecek tablolar için de — 025/157 kalıbının
-- migrationı çalıştıran rolün kolu).
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE ALL ON TABLES FROM public, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM public, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE ALL ON FUNCTIONS FROM public, anon, authenticated;

-- Mevcut damgalı ama henüz LEAK üretmemiş diziler için hijyen (yoksa no-op).
DO $seq$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.oid, n.nspname, c.relname
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'S'
       AND (has_sequence_privilege('anon', c.oid, 'SELECT')
            OR has_sequence_privilege('authenticated', c.oid, 'SELECT')
            OR has_sequence_privilege('anon', c.oid, 'USAGE'))
  LOOP
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM public, anon, authenticated',
                   r.nspname, r.relname);
  END LOOP;
END
$seq$;

-- Eski yığınlarda 168 dışındaki tablolar da PUBLIC/anon default
-- ayrıcalığıyla damgalanmış olabilir. Yalnız PUBLIC ve anon temizlenir;
-- authenticated'a açıkça verilmiş uygulama hakları korunur.
DO $legacy_acl$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.oid, n.nspname, c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relkind IN ('r', 'p', 'v', 'm')
       AND (
         has_table_privilege('anon', c.oid, 'SELECT')
         OR has_table_privilege('anon', c.oid, 'INSERT')
         OR has_table_privilege('anon', c.oid, 'UPDATE')
         OR has_table_privilege('anon', c.oid, 'DELETE')
         OR has_table_privilege('anon', c.oid, 'TRUNCATE')
       )
  LOOP
    EXECUTE format(
      'REVOKE ALL ON TABLE %I.%I FROM PUBLIC, anon',
      r.nspname, r.relname
    );
  END LOOP;
END
$legacy_acl$;

INSERT INTO supabase_migrations.schema_migrations (version, name, statements)
SELECT '196', '196_sec3_human_review_acl_fix', NULL
 WHERE NOT EXISTS (
   SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '196'
 );

DO $final$
DECLARE v_cnt int;
BEGIN
  IF has_table_privilege('anon','public.human_review_assignments','SELECT')
     OR has_table_privilege('anon','public.human_review_assignments','TRUNCATE')
     OR has_table_privilege('authenticated','public.human_review_assignments','SELECT')
     OR has_table_privilege('authenticated','public.human_review_assignments','TRUNCATE')
     OR has_table_privilege('public','public.human_review_assignments','SELECT')
  THEN
    RAISE EXCEPTION 'FINAL_196: human_review_assignments ACL sızıntısı sürüyor.';
  END IF;

  IF (SELECT relrowsecurity FROM pg_class
       WHERE oid='public.human_review_assignments'::regclass) IS NOT TRUE
     OR EXISTS (SELECT 1 FROM pg_policy
                WHERE polrelid='public.human_review_assignments'::regclass)
  THEN
    RAISE EXCEPTION 'FINAL_196: RLS/sıfır-politika sözleşmesi bozuldu.';
  END IF;

  -- 158 FINAL matrisinin bütünü artık temiz olmalı.
  SELECT count(*) INTO v_cnt
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='public' AND c.relkind IN ('r','p','v')
     AND (has_table_privilege('anon',c.oid,'SELECT')
          OR has_table_privilege('anon',c.oid,'INSERT')
          OR has_table_privilege('anon',c.oid,'UPDATE')
          OR has_table_privilege('anon',c.oid,'DELETE')
          OR has_table_privilege('anon',c.oid,'TRUNCATE'));
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'FINAL_196: hâlâ % public nesnede anon DML/TRUNCATE hakkı var.', v_cnt;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='196') THEN
    RAISE EXCEPTION 'FINAL_196: history kaydi yok.';
  END IF;

  RAISE NOTICE 'SEC3_196 OK: human_review_assignments sıfır-istemci-hakkı + supabase_admin varsayılan damgası kesildi';
END
$final$;

COMMIT;
