-- ============================================================
-- 201_billing_read_rpc.sql
-- AK-12 UYGULAMA EKSİKLERİ-1: Abonelik okuma yüzü (SECURITY DEFINER RPC)
-- ============================================================
-- AMAÇ:
--   200'de kurulan dört tablo RLS+sıfır politika olduğu için istemci
--   okuma yolu YOKTU. Bu migration yalnız üç OKUMA RPC üretir:
--     1) get_effective_entitlements() — çağıran kullanıcının yürürlükte
--        entitlement haritası (free taban + aktif plan bindirmesi).
--     2) get_my_subscription()       — kendi aktif abonelik özeti;
--        kayıt yoksa free varsayılanı (CLAUDE.md kuralı 1).
--     3) get_public_plans()          — vitrin: aktif planların kamuya
--        açık alanları (anon+authenticated; fiyat/özellik listesi).
--   YAZMA RPC'Sİ YOK — v1 ücretsiz; abonelik açma/iade yolu yalnız
--   service_role (gelecek webhook/entegrasyon, CLAUDE.md).
--
-- SÖZLEŞME:
--   1) Kimlik parametre olarak alınmaz; hepsi auth.uid()'den türetir.
--      auth.uid() YOKSA 42501 (110 sözleşme kalıbı).
--   2) Fail-open ürün kuralı: aktif kayıt yok/plan pasif/süresi geçmiş
--      = FREE entitlement'lar. Free tablosu hiç yoksa '{}' döner ve
--      uygulama tarafı FREE varsayılanlarını uygular — ücretsiz her
--      zaman çalışır, okuma yolu asla kullanıcıyı kilitlemez.
--   3) lazy-expiry: süresi geçmiş 'active' satır okumada expired
--      SAYILIR (cron/retention ayrı üründür; satır durumu değişmez).
--   4) Definer gövdeleri tablolara dokunmaz (yalnız SELECT);
--      search_path sabit, prosecdef doğrulanır (FINAL).
-- ============================================================

BEGIN;

-- ------------------------------------------------------------
-- GUARD_201 — taban 200 + dört tablo yerinde
-- ------------------------------------------------------------
DO $guard$
DECLARE v_max int;
BEGIN
  SELECT max(version::int) INTO v_max
    FROM supabase_migrations.schema_migrations;

  IF v_max IS NULL OR v_max <> 200 THEN
    RAISE EXCEPTION 'GUARD_201: taban migration 200 degil (max=%).', v_max;
  END IF;

  IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations
              WHERE version = '201') THEN
    RAISE EXCEPTION 'GUARD_201: 201 kaydı zaten var.';
  END IF;

  IF (SELECT count(*) FROM information_schema.tables
       WHERE table_schema='public'
         AND table_name IN ('plans','subscriptions','entitlements','billing_events')) <> 4
  THEN
    RAISE EXCEPTION 'GUARD_201: 200 tabloları eksik — önce 200 uygulanmalı.';
  END IF;
END
$guard$;

-- ------------------------------------------------------------
-- 1) get_effective_entitlements — yürürlükte entitlement haritası
--    free taban + aktif plan bindirmesi; anahtar kümesi free seed'i
--    (7 anahtar, 200 CHECK'i) ile sınırlıdır.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_effective_entitlements()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_free uuid;
  v_plan uuid;
  v_result jsonb;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT p.id INTO v_free
    FROM public.plans p
   WHERE p.slug = 'free';

  -- Aktif ve süresi geçmemiş, aktif PLANA bağlı tek kayıt (partial
  -- unique idx_subscriptions_one_active tekliği garanti eder; ORDER BY
  -- yalnız savunma amaçlı determinizmdir).
  SELECT s.plan_id INTO v_plan
    FROM public.subscriptions s
    JOIN public.plans p
      ON p.id = s.plan_id
     AND p.is_active = true
   WHERE s.user_id = v_user
     AND s.status = 'active'
     AND (s.expires_at IS NULL OR s.expires_at > now())
   ORDER BY s.started_at DESC
   LIMIT 1;

  -- Kural 1: aktif kayıt yok = free. Pasif plana bağlı kayıt da free'a
  -- düşer (yukarıdaki JOIN), lazy-expiry aynı yoldan geçer.
  IF v_plan IS NULL THEN
    v_plan := v_free;
  END IF;

  IF v_plan IS NULL THEN
    -- Free plan satırı yok (bozuk kurulum): kullanıcıyı kilitleme —
    -- boş nesne; uygulama FREE varsayılanlarını uygular.
    RETURN '{}'::jsonb;
  END IF;

  SELECT coalesce(jsonb_object_agg(k.feature_key,
                                   coalesce(o.feature_value, k.feature_value)),
                  '{}'::jsonb)
    INTO v_result
    FROM public.entitlements k
    LEFT JOIN public.entitlements o
      ON o.plan_id = v_plan
     AND o.feature_key = k.feature_key
   WHERE k.plan_id = v_free;

  RETURN v_result;
END;
$$;

-- ------------------------------------------------------------
-- 2) get_my_subscription — kendi abonelik özeti (kayıt yok = free)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_subscription()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_row record;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT p.slug, p.name, s.status, s.started_at, s.expires_at, s.auto_renew
    INTO v_row
    FROM public.subscriptions s
    JOIN public.plans p
      ON p.id = s.plan_id
     AND p.is_active = true
   WHERE s.user_id = v_user
     AND s.status = 'active'
     AND (s.expires_at IS NULL OR s.expires_at > now())
   ORDER BY s.started_at DESC
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'is_subscribed', false,
      'plan_slug',     'free',
      'plan_name',     'Ücretsiz',
      'status',        'free_default',
      'started_at',    NULL,
      'expires_at',    NULL,
      'auto_renew',    false
    );
  END IF;

  RETURN jsonb_build_object(
    'is_subscribed', true,
    'plan_slug',     v_row.slug,
    'plan_name',     v_row.name,
    'status',        v_row.status,
    'started_at',    v_row.started_at,
    'expires_at',    v_row.expires_at,
    'auto_renew',    v_row.auto_renew
  );
END;
$$;

-- ------------------------------------------------------------
-- 3) get_public_plans — vitrin listesi (kamuya açık alanlar yalnız)
--    internal alanlar (display_order iç sıralama amaçlıdır, sızma
--    yok; id YAYILMAZ — slug sözdizimi zaten dış kimliktir).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_public_plans()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_result jsonb;
BEGIN
  SELECT coalesce(jsonb_agg(row_to_json(t)::jsonb ORDER BY t.display_order),
                  '[]'::jsonb)
    INTO v_result
    FROM (
      SELECT p.slug,
             p.name,
             p.price,
             p.currency,
             p.billing_interval,
             p.is_popular,
             p.display_order
        FROM public.plans p
       WHERE p.is_active = true
    ) t;

  RETURN v_result;
END;
$$;

-- ------------------------------------------------------------
-- ACL hijyeni — önce örtük PUBLIC hakkını kapat, sonra dar ver.
-- ------------------------------------------------------------
REVOKE ALL ON FUNCTION public.get_effective_entitlements() FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_my_subscription()        FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_public_plans()           FROM public, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.get_effective_entitlements() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_subscription()        TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_plans()           TO anon, authenticated;

-- ------------------------------------------------------------
-- History — idempotent
-- ------------------------------------------------------------
INSERT INTO supabase_migrations.schema_migrations (version, name, statements)
SELECT '201', '201_billing_read_rpc', NULL
 WHERE NOT EXISTS (
   SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '201'
 );

-- ------------------------------------------------------------
-- FINAL_201 — fail-closed ACL/definer matrisi
-- ------------------------------------------------------------
DO $final$
BEGIN
  -- Üçü de SECURITY DEFINER ve search_path sabit olmalı.
  IF EXISTS (
    SELECT 1 FROM pg_proc pr
      JOIN pg_namespace n ON n.oid = pr.pronamespace
     WHERE n.nspname = 'public'
       AND pr.proname IN ('get_effective_entitlements','get_my_subscription','get_public_plans')
       AND (pr.prosecdef IS DISTINCT FROM true
            OR coalesce(array_to_string(pr.proconfig,','),'') NOT LIKE 'search_path=%')
  ) OR (SELECT count(*) FROM pg_proc pr
          JOIN pg_namespace n ON n.oid = pr.pronamespace
         WHERE n.nspname = 'public'
           AND pr.proname IN ('get_effective_entitlements','get_my_subscription','get_public_plans')) <> 3
  THEN
    RAISE EXCEPTION 'FINAL_201: definer/search_path matrisi bozuk.';
  END IF;

  IF NOT has_function_privilege('authenticated','public.get_effective_entitlements()','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.get_my_subscription()','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.get_public_plans()','EXECUTE')
  THEN
    RAISE EXCEPTION 'FINAL_201: authenticated EXECUTE eksik.';
  END IF;

  -- anon yalnız vitrini çağırabilir; resolver/kendi-kaydı KAPALI.
  IF has_function_privilege('anon','public.get_effective_entitlements()','EXECUTE')
     OR has_function_privilege('anon','public.get_my_subscription()','EXECUTE')
  THEN
    RAISE EXCEPTION 'FINAL_201: anon resolver/kayıd sızıntısı.';
  END IF;

  IF NOT has_function_privilege('anon','public.get_public_plans()','EXECUTE') THEN
    RAISE EXCEPTION 'FINAL_201: anon vitrin hakkı yok.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='201') THEN
    RAISE EXCEPTION 'FINAL_201: history kaydı yok.';
  END IF;

  RAISE NOTICE 'BILLING_201 OK: entitlement resolver + kendi-kaydı (authenticated) + vitrin (anon) kuruldu; ACL matrisi temiz';
END
$final$;

COMMIT;
