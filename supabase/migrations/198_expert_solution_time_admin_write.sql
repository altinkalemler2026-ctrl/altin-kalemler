-- ============================================================================
-- 198_expert_solution_time_admin_write.sql
-- AK-08 / madde 5: expert_solution_time_seconds İÇİN GÜVENLİ ADMİN YAZMA YOLU
-- ============================================================================
-- BAĞLAM:
--   questions.expert_solution_time_seconds (T) 128'de eklendi; V3 puanlama
--   (faz30d_v3_score_answer / _record_answer_events) T'yi OKUR. Şimdiye kadar
--   T'yi yazan meşru bir yol YOKTU: 157 sertleştirmesi sonrası istemciler
--   questions'a doğrudan UPDATE yapamaz (doğru — ham yazım V3 skorunu
--   deforme ederdi). Bu migration tek kapılı yazıcı RPC'sini ekler.
--
-- SÖZLEŞME:
--   * public.admin_set_expert_solution_time(question_id, seconds)
--     - service_role YA DA questions.edit yetkisi (169 kalıbı auth kapısı).
--     - seconds: 1..3600 tam sayı (NULL red — alan temizleme bilinçli olarak
--       bu RPC'nin kapsamı dışıdır; 128 CHECK (>0) sözleşmesi aynen korunur).
--     - Yalnız questions.expert_solution_time_seconds kolonuna dokunur;
--       approval_status / is_active / soru içeriği DEĞİŞMEZ.
--     - admin_audit_log'a before/after izi yazar (171 kalıbı).
--   * V3 PUANLAMA KURALLARI DEĞİŞMEZ: 128 fonksiyonlarına dokunulmaz;
--     T okuma yolu aynıdır. Yazıcı yalnız T'nin MEŞRU kaynağını değiştirir.
--   * anon: EXECUTE yok. authenticated: EXECUTE var (iç kapı fail-closed).
--
-- İDEMPOTENT: create or replace + açık GRANT/REVOKE + history IF-NOT-EXISTS.
-- ROLLBACK (yalnız bu migration UYGULANMAMIŞ ortamlar):
--   DROP FUNCTION public.admin_set_expert_solution_time(uuid,integer);
--   history version='198' satırı silinir. Tablo/DML/CONSTRAINT değişmez.
-- ============================================================================

BEGIN;

DO $guard$
DECLARE v_max int;
BEGIN
  SELECT max(version::int) INTO v_max
    FROM supabase_migrations.schema_migrations;

  IF v_max IS NULL OR v_max <> 197 THEN
    RAISE EXCEPTION 'GUARD_198: taban migration 197 degil (max=%).', v_max;
  END IF;

  IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations
              WHERE version = '198') THEN
    RAISE EXCEPTION 'GUARD_198: 198 kaydi zaten var — yeniden uygulama GUARD disi.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema='public' AND table_name='questions'
                    AND column_name='expert_solution_time_seconds')
  THEN
    RAISE EXCEPTION 'GUARD_198: 128 kolonu yok — zincir bozuk.';
  END IF;

  IF to_regprocedure('private.current_user_has_admin_permission(text)') IS NULL
     OR to_regclass('public.admin_audit_log') IS NULL
     OR to_regclass('public.questions') IS NULL
  THEN
    RAISE EXCEPTION 'GUARD_198: 013/025 taban nesneleri eksik.';
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.admin_set_expert_solution_time(
  p_question_id uuid,
  p_seconds     integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_old integer;
  v_q   public.questions%ROWTYPE;
BEGIN
  -- Çağıran kapısı (fail-closed) ------------------------------------------
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT private.current_user_has_admin_permission('questions.edit')
  THEN
    RAISE EXCEPTION 'Uzman cozum suresi yazmak icin questions.edit yetkisi gerekli.'
      USING ERRCODE = '42501';
  END IF;

  IF p_question_id IS NULL THEN
    RAISE EXCEPTION 'GIRDI: soru kimliği zorunlu.' USING ERRCODE = '22023';
  END IF;
  IF p_seconds IS NULL OR p_seconds < 1 OR p_seconds > 3600 THEN
    RAISE EXCEPTION 'GIRDI: saniye 1..3600 tam sayı olmalı (NULL temizleme bu RPC''de yok).'
      USING ERRCODE = '22023';
  END IF;

  -- Satır kilidi + varlık ---------------------------------------------------
  SELECT q.* INTO v_q
    FROM public.questions q
   WHERE q.id = p_question_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Soru bulunamadı.' USING ERRCODE = 'P0002';
  END IF;

  v_old := v_q.expert_solution_time_seconds;

  UPDATE public.questions
     SET expert_solution_time_seconds = p_seconds
   WHERE id = p_question_id;

  INSERT INTO public.admin_audit_log (
    actor_user_id, action_code, entity_type, entity_id, before_data, after_data
  )
  VALUES (
    auth.uid(),
    'question.expert_solution_time.set',
    'question',
    p_question_id,
    jsonb_build_object('expert_solution_time_seconds', v_old),
    jsonb_build_object('expert_solution_time_seconds', p_seconds)
  );

  RETURN jsonb_build_object(
    'status', 'updated',
    'question_id', p_question_id,
    'before', v_old,
    'after', p_seconds);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_expert_solution_time(uuid, integer)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_expert_solution_time(uuid, integer)
  TO authenticated, service_role;

-- ------------------------------------------------------------
-- History — idempotent
-- ------------------------------------------------------------
INSERT INTO supabase_migrations.schema_migrations (version, name, statements)
SELECT '198', '198_expert_solution_time_admin_write', NULL
 WHERE NOT EXISTS (
   SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='198'
 );

-- ------------------------------------------------------------
-- FINAL_198 — fail-closed son matris
-- ------------------------------------------------------------
DO $final$
BEGIN
  IF to_regprocedure('public.admin_set_expert_solution_time(uuid,integer)') IS NULL THEN
    RAISE EXCEPTION 'FINAL_198: yazıcı RPC yok.';
  END IF;

  IF has_function_privilege('anon','public.admin_set_expert_solution_time(uuid,integer)','EXECUTE')
  THEN
    RAISE EXCEPTION 'FINAL_198: anon EXECUTE sızıntısı.';
  END IF;
  IF NOT (has_function_privilege('authenticated','public.admin_set_expert_solution_time(uuid,integer)','EXECUTE')
          AND has_function_privilege('service_role','public.admin_set_expert_solution_time(uuid,integer)','EXECUTE'))
  THEN
    RAISE EXCEPTION 'FINAL_198: authenticated/service_role GRANT eksik.';
  END IF;

  -- 128 CHECK sözleşmesi olduğu gibi durmalı (>0 veya NULL)
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname='questions_expert_solution_time_seconds_check'
                    AND contype='c')
  THEN
    RAISE EXCEPTION 'FINAL_198: 128 CHECK kısıtı kayboldu.';
  END IF;

  -- V3 okuma/yazım fonksiyonları yerinde (kurallar değişmedi)
  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
                  WHERE n.nspname='private' AND p.proname='faz30d_v3_record_answer_events')
     OR NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
                  WHERE n.nspname='private' AND p.proname='faz30d_v3_score_answer')
  THEN
    RAISE EXCEPTION 'FINAL_198: V3 skorlama fonksiyonları eksik.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='198') THEN
    RAISE EXCEPTION 'FINAL_198: history kaydi yok.';
  END IF;

  RAISE NOTICE 'EXP198 OK: expert_solution_time güvenli admin yazıcı (V3 kuralları değişmedi)';
END
$final$;

COMMIT;
