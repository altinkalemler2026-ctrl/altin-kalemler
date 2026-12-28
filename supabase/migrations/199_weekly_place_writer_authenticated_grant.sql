-- ============================================================================
-- 199_weekly_place_writer_authenticated_grant.sql
-- AK-09 ENTEGRASYON DÜZELTMESİ — 171c'nin YARIM GÖMÜLEN ikinci GRANT'ı
-- ============================================================================
-- BULGU (AK-09 entegrasyon ACL spot testi A3, ölçüldü):
--   public.place_question_in_weekly_vault INVOKER SQL sarmalayıcıdır
--   (prosecdef=f); gövdesi private.place_question_in_weekly_vault'u
--   ÇAĞIRAN rolle koşar. AK-08 171 dosyası private kopyaya yalnız
--   service_role verdi (satır 997-998); drafts/ak-weekly-placement-171/
--   171c_weekly_place_authenticated_grant.sql'nin İKİNCİ GRANT'ı
--   (private → authenticated) 171'e gömülmedi. Sonuç: panel oturumu
--   (authenticated) yazıcıyı çağıramıyor → 42501 (AK-08'in kendi 171c
--   başlığında tarif ettiği "permission denied for function" E2E bulgusu
--   geri geldi). AK-08 testleri yalnız service_role koştuğu için bu yol
--   hiç sınanmadı; ACL spot A3 ile doğrulandı.
--
-- DÜZELTME: Yalnız eksik EXECUTE grant'ı — 171c'nin birebir kendisi.
--   Fonksiyon gövdelerine, REVOKE'lara, başka hiçbir ACL'ye dokunulmaz.
--   private.place_question_in_weekly_vault SECURITY DEFINER'dır; iç
--   kontroller (auth.uid kapısı 42501, ai.manage/questions.approve/
--   questions.edit yeniden-doğrulaması, advisory kilit + satır kilidi)
--   AYNEN geçerlidir — bu migration yalnız kapıya YÜRÜME hakkı vermez,
--   kapının kendisi fail-closed durur.
--
-- GEREKÇE (neden 171'e geri yazılmadı): append-only ilke — uygulanmış
--   zincir dosyaları değiştirilmez; düzeltme yeni sürüm olarak eklenir.
--
-- ROLLBACK:
--   REVOKE EXECUTE ON FUNCTION private.place_question_in_weekly_vault(uuid,uuid,uuid,text,uuid) FROM authenticated;
--   DELETE FROM supabase_migrations.schema_migrations WHERE version='199';
-- ============================================================================

BEGIN;

DO $guard$
DECLARE v_max int;
BEGIN
  SELECT max(version::int) INTO v_max
    FROM supabase_migrations.schema_migrations;

  IF v_max IS NULL OR v_max <> 198 THEN
    RAISE EXCEPTION 'GUARD_199: taban migration 198 degil (max=%).', v_max;
  END IF;

  IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations
              WHERE version = '199') THEN
    RAISE EXCEPTION 'GUARD_199: 199 kaydi zaten var.';
  END IF;

  IF to_regprocedure('private.place_question_in_weekly_vault(uuid,uuid,uuid,text,uuid)') IS NULL
     OR to_regprocedure('public.place_question_in_weekly_vault(uuid,uuid,uuid,text,uuid)') IS NULL THEN
    RAISE EXCEPTION 'GUARD_199: 171 yazici fonksiyonlari yok (171 oncelikli).';
  END IF;
END
$guard$;

GRANT EXECUTE
  ON FUNCTION private.place_question_in_weekly_vault(uuid, uuid, uuid, text, uuid)
  TO authenticated;

INSERT INTO supabase_migrations.schema_migrations (version, name, statements)
SELECT '199', '199_weekly_place_writer_authenticated_grant', NULL
 WHERE NOT EXISTS (
   SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '199'
 );

DO $final$
BEGIN
  IF NOT has_function_privilege('authenticated',
       'private.place_question_in_weekly_vault(uuid,uuid,uuid,text,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated',
       'public.place_question_in_weekly_vault(uuid,uuid,uuid,text,uuid)', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'FINAL_199: authenticated EXECUTE zinciri (public+private) tamamlanmadi.';
  END IF;

  IF has_function_privilege('anon',
       'public.place_question_in_weekly_vault(uuid,uuid,uuid,text,uuid)', 'EXECUTE')
     OR has_function_privilege('anon',
       'private.place_question_in_weekly_vault(uuid,uuid,uuid,text,uuid)', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'FINAL_199: anon sızıntısı.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='199') THEN
    RAISE EXCEPTION 'FINAL_199: history kaydi yok.';
  END IF;

  RAISE NOTICE 'PLACEGRANT_199 OK: panel yazma yolu (authenticated public+private EXECUTE) tamam';
END
$final$;

COMMIT;
