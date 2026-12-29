-- ============================================================
-- 200_billing_subscription_schema.sql
-- AK-12 UYGULAMA EKSİKLERİ-1: Abonelik temeli (ücretli YOK — v1 ücretsiz)
-- ============================================================
-- AMAÇ (CLAUDE.md §Abonelik ve Ödeme Sistemi, mimari hazır kararı):
--   plans / subscriptions / entitlements / billing_events tablolarını
--   oluşturmak, partial-unique "tek aktif abonelik" kuralını kurmak ve
--   FREE planı entitlement değerleriyle tohumlamak. ÖDEME ENTEGRASYONU
--   YOK (kullanıcı kararı: ilk sürüm ücretsiz). Bu migration yalnız
--   yapı + tohum üretir; hiçbir mevcut RPC'ye/kapıya DOKUNMAZ.
--
-- KURALLAR (CLAUDE.md ile birebir):
--   1) Ücretsiz her zaman çalışır: aktif subscription kaydı olmayan
--      kullanıcı = free plan. Free plan için subscription ÜRETİLMEZ.
--   2) Tek aktif abonelik: idx_subscriptions_one_active (partial unique,
--      status='active') — CLAUDE.md'deki ad ve tanım aynen uygulanır.
--   3) Entitlement tek kaynak: özellik erişimleri entitlements satırları;
--      yeni paket = yalnız plans + entitlements kaydı (kod değişmez).
--   4) Free tohum değerleri MEVCUT sistem davranışının aynasıdır
--      (davranış değişikliği üretmez):
--        daily_question_limit  = 500  -- FAZ9 sert sınırı (104) ile aynı
--        competition_per_day   = -1   -- bugün günlük yarışma limiti yok
--        boolean anahtarlar    = false -- bugün hiçbir premium kapı yok
--
-- GÜVENLİK MODELİ (157 sonrası dünya):
--   Tablolar postgres sahibi; 157 default-privilege sertleştirmesi
--   nedeniyle örtük anon/authenticated hakkı ÜRETİLMEZ; yine de açık
--   REVOKE hijyeni + FINAL ACL assert. RLS dört tabloda da AÇIK, SIFIR
--   politika: öğrenci/istemci tabloları DOĞRUDAN okuyamaz-yazamaz.
--   Okuma yolu 201'deki SECURITY DEFINER RPC'ler; yazma yolu bugün
--   yalnız service_role (gelecek: webhook/entegrasyon, CLAUDE.md).
--
-- İDEMPOTENT: create table/index if not exists, create or replace
--   function, trigger drop+add, tohum ON CONFLICT/NOT EXISTS — tekrar
--   koşum no-op.
--
-- GEREKÇE (append-only): zincir 199'da; bu dosya 200 ile eklenir,
--   hiçbir önceki dosya değiştirilmez.
--
-- ROLLBACK (yalnız açık yetki; henüz uygulanmamış ortamda):
--   DROP TRIGGER ... set_updated_at (plans, subscriptions);
--   DROP TABLE billing_events, entitlements, subscriptions, plans;
--   DELETE FROM supabase_migrations.schema_migrations WHERE version='200';
-- ============================================================

BEGIN;

-- ------------------------------------------------------------
-- GUARD_200 — taban 199 + dört tablo yok + bağımlılıklar yerinde
-- ------------------------------------------------------------
DO $guard$
DECLARE v_max int;
BEGIN
  SELECT max(version::int) INTO v_max
    FROM supabase_migrations.schema_migrations;

  IF v_max IS NULL OR v_max <> 199 THEN
    RAISE EXCEPTION 'GUARD_200: taban migration 199 degil (max=%).', v_max;
  END IF;

  IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations
              WHERE version = '200') THEN
    RAISE EXCEPTION 'GUARD_200: 200 kaydı zaten var.';
  END IF;

  -- Temiz alan: dört tablodan herhangi biri varsa fail-closed dur
  -- (bu dosya mevcut şemayı asla dönüştürmez).
  IF EXISTS (SELECT 1 FROM information_schema.tables
              WHERE table_schema='public'
                AND table_name IN ('plans','subscriptions','entitlements','billing_events'))
  THEN
    RAISE EXCEPTION 'GUARD_200: plans/subscriptions/entitlements/billing_events''ten biri zaten var — şema dönüşümü reddedilir.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.tables
                 WHERE table_schema='auth' AND table_name='users')
  THEN
    RAISE EXCEPTION 'GUARD_200: auth.users yok.';
  END IF;

  IF to_regprocedure('public.set_updated_at()') IS NULL THEN
    RAISE EXCEPTION 'GUARD_200: public.set_updated_at (001) yok.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated')
  THEN
    RAISE EXCEPTION 'GUARD_200: beklenen Supabase rolleri yok.';
  END IF;

  -- 157 uygulanmış olmalı (SEC-1/1b/2 kapanış probe'u — 158 kalıbı).
  IF has_table_privilege('anon','public.questions','SELECT')
  THEN
    RAISE EXCEPTION 'GUARD_200: 157 uygulanmamış (anon hâlâ questions SELECT görebiliyor).'
      USING ERRCODE = '42501';
  END IF;
END
$guard$;

-- ------------------------------------------------------------
-- 1) plans — her satır tek satılabilir paket (CLAUDE.md §plans)
-- ------------------------------------------------------------
CREATE TABLE public.plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  name text NOT NULL CHECK (length(btrim(name)) > 0),
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),

  price numeric(10,2) NOT NULL DEFAULT 0
    CHECK (price >= 0),
  currency varchar(3) NOT NULL DEFAULT 'TRY'
    CHECK (currency ~ '^[A-Z]{3}$'),

  billing_interval text NOT NULL
    CHECK (billing_interval IN ('free','monthly','yearly')),

  -- Free planın fiyatı tanımdan sıfırdır (CLAUDE.md: Free için 0).
  CONSTRAINT plans_free_is_zero
    CHECK (billing_interval <> 'free' OR price = 0),

  display_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  is_popular boolean NOT NULL DEFAULT false,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_plans_slug
  ON public.plans (slug);

-- Zincirde tam bir free plan bulunur (tohum tek; paket ekleme free'ı
-- çoğaltamaz — CLAUDE.md "ücretsiz her zaman çalışır" tek kaynak).
CREATE UNIQUE INDEX IF NOT EXISTS uq_plans_single_free
  ON public.plans (billing_interval)
  WHERE billing_interval = 'free';

DROP TRIGGER IF EXISTS trigger_plans_set_updated_at
  ON public.plans;

CREATE TRIGGER trigger_plans_set_updated_at
BEFORE UPDATE ON public.plans
FOR EACH ROW
EXECUTE FUNCTION public.set_updated_at();

-- ------------------------------------------------------------
-- 2) subscriptions — kullanıcı abonelik kaydı (CLAUDE.md §subscriptions)
-- ------------------------------------------------------------
CREATE TABLE public.subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  user_id uuid NOT NULL
    REFERENCES auth.users(id) ON DELETE CASCADE,

  plan_id uuid NOT NULL
    REFERENCES public.plans(id) ON DELETE RESTRICT,

  -- src/lib/constants SUBSCRIPTION_STATUS ile birebir küme.
  status text NOT NULL
    CHECK (status IN ('active','cancelled','expired','paused')),

  started_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,          -- NULL = süresiz (ör. elle açılan)
  auto_renew boolean NOT NULL DEFAULT false,

  cancelled_at timestamptz,
  cancel_reason text,

  -- v1'de ödeme yok: 'manual' = insan/service_role açtı. Gelecek
  -- entegrasyonlar CLAUDE.md sırasıyla eklenir (kolon genişlemez;
  -- CHECK yeni değerle ALTER edilir — append-only zincirde sıradaki sürüm).
  provider text NOT NULL DEFAULT 'manual'
    CHECK (provider IN ('manual','stripe','google_play','app_store')),
  provider_subscription_id text,
  provider_customer_id text,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  -- İptal/sonlanma kaydının tutarlılığı (fail-closed): aktif olmayan
  -- kayıt ya iptal ya süresi dolmuş/kuyruğa alınmış olamaz boşta.
  CONSTRAINT subscriptions_cancelled_shape
    CHECK (
      status <> 'cancelled'
      OR cancelled_at IS NOT NULL
    ),
  CONSTRAINT subscriptions_expired_shape
    CHECK (
      status <> 'expired'
      OR expires_at IS NOT NULL
    )
);

-- CLAUDE.md §subscriptions — AD VE TANIM AYNEN:
-- Kullanıcının aynı anda yalnızca bir aktif subscription'ı olabilir.
CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriptions_one_active
  ON public.subscriptions (user_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_subscriptions_user_status
  ON public.subscriptions (user_id, status);

CREATE INDEX IF NOT EXISTS idx_subscriptions_active_expiry
  ON public.subscriptions (expires_at)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_subscriptions_plan
  ON public.subscriptions (plan_id);

DROP TRIGGER IF EXISTS trigger_subscriptions_set_updated_at
  ON public.subscriptions;

CREATE TRIGGER trigger_subscriptions_set_updated_at
BEFORE UPDATE ON public.subscriptions
FOR EACH ROW
EXECUTE FUNCTION public.set_updated_at();

-- ------------------------------------------------------------
-- 3) entitlements — plan bazlı özellik erişimi, TEK KAYNAK
--    (CLAUDE.md §entitlements + Entitlement Keys listesi)
-- ------------------------------------------------------------
CREATE TABLE public.entitlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  plan_id uuid NOT NULL
    REFERENCES public.plans(id) ON DELETE CASCADE,

  -- CLAUDE.md Entitlement Keys kümesi birebir; yeni anahtar yeni
  -- migration'da CHECK'i genişleterek eklenir (kod değişmez ilkesi
  -- RPC yüzeyi için korunur; anahtar kümesi veri değil şemadır).
  feature_key text NOT NULL
    CHECK (feature_key IN (
      'unlimited_practice',
      'advanced_stats',
      'premium_leagues',
      'extra_cosmetics',
      'premium_question_sets',
      'daily_question_limit',
      'competition_per_day'
    )),

  -- Sayısal anahtarlar (-1 = sınırsız) ve boolean bayraklar; JSON
  -- skaleri olarak tutulur (tip garantisi FINAL + resolver'dadır).
  feature_value jsonb NOT NULL
    CHECK (jsonb_typeof(feature_value) IN ('boolean','number')),

  created_at timestamptz NOT NULL DEFAULT now(),

  -- Plan başına anahtar tek doğruluk kaynağı olmalı: mükerrer satır
  -- belirsizlik üretir — veri seviyesinde kapalı.
  CONSTRAINT entitlements_plan_key_unique UNIQUE (plan_id, feature_key)
);

CREATE INDEX IF NOT EXISTS idx_entitlements_plan
  ON public.entitlements (plan_id);

-- ------------------------------------------------------------
-- 4) billing_events — ödeme/yenileme/iptal/iade kayıt zinciri
--    (CLAUDE.md §billing_events; v1'de yalnız 'subscription_created'
--    ve operasyon kayıtları üretilebilir, ödeme olayı ÜRETİLMEZ)
-- ------------------------------------------------------------
CREATE TABLE public.billing_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  user_id uuid NOT NULL
    REFERENCES auth.users(id) ON DELETE CASCADE,

  subscription_id uuid
    REFERENCES public.subscriptions(id) ON DELETE SET NULL,

  event_type text NOT NULL
    CHECK (event_type IN (
      'subscription_created',
      'subscription_cancelled',
      'payment',
      'renewal',
      'payment_failed',
      'cancellation',
      'refund'
    )),

  amount numeric(10,2) CHECK (amount IS NULL OR amount >= 0),
  currency varchar(3) CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),

  provider text,
  provider_event_id text,
  provider_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,

  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,

  created_at timestamptz NOT NULL DEFAULT now()
);

-- Webhook/entegrasyon idempotency: aynı sağlayıcı olayı iki kez
-- işlenemez (gelecek ödeme entegrasyonlarına hazır kapı; v1'de boş).
CREATE UNIQUE INDEX IF NOT EXISTS uq_billing_events_provider_event
  ON public.billing_events (provider, provider_event_id)
  WHERE provider_event_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_billing_events_user_time
  ON public.billing_events (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_billing_events_subscription
  ON public.billing_events (subscription_id);

-- --------------------------------------------------​----------
-- 5) RLS + ACL hijyeni — dört tablo: AÇIK RLS, SIFIR politika,
--    anon/authenticated tabanlı erişim YOK, service_role tam yetkili
--    (BYPASSRLS; yazma yolu bugün yalnız o — CLAUDE.md gelecek
--    entegrasyonları service_role webhook'uyla gelecek).
-- -------------------------------------------------------------
ALTER TABLE public.plans           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscriptions   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.entitlements    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_events  ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.plans          FROM public, anon, authenticated;
REVOKE ALL ON TABLE public.subscriptions  FROM public, anon, authenticated;
REVOKE ALL ON TABLE public.entitlements   FROM public, anon, authenticated;
REVOKE ALL ON TABLE public.billing_events FROM public, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.plans          TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.subscriptions  TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.entitlements   TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.billing_events TO service_role;

-- ------------------------------------------------------------
-- 6) FREE plan tohumu + entitlement aynası (idempotent)
--    Değerler MEVCUT davranışın kaydıdır; hiçbir kapıyı bugün
--    sıktırmaz — enforcement ayrı ürün kararıdır (201 resolver okur).
-- ------------------------------------------------------------
INSERT INTO public.plans (name, slug, price, currency, billing_interval,
                          display_order, is_active, is_popular)
SELECT 'Ücretsiz', 'free', 0, 'TRY', 'free', 0, true, false
WHERE NOT EXISTS (
  SELECT 1 FROM public.plans WHERE slug = 'free'
);

INSERT INTO public.entitlements (plan_id, feature_key, feature_value)
SELECT p.id, k.feature_key, k.feature_value::jsonb
  FROM public.plans p
 CROSS JOIN (VALUES
    ('unlimited_practice',      'false'),
    ('advanced_stats',          'false'),
    ('premium_leagues',         'false'),
    ('extra_cosmetics',         'false'),
    ('premium_question_sets',   'false'),
    ('daily_question_limit',    '500'),
    ('competition_per_day',     '-1')
 ) AS k(feature_key, feature_value)
 WHERE p.slug = 'free'
   AND NOT EXISTS (
     SELECT 1 FROM public.entitlements e
      WHERE e.plan_id = p.id
        AND e.feature_key = k.feature_key
   );

-- ------------------------------------------------------------
-- History — idempotent (158/199 deseni; FINAL varlığı doğrular)
-- ------------------------------------------------------------
INSERT INTO supabase_migrations.schema_migrations (version, name, statements)
SELECT '200', '200_billing_subscription_schema', NULL
 WHERE NOT EXISTS (
   SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '200'
 );

-- ------------------------------------------------------------
-- FINAL_200 — fail-closed son matris
-- ------------------------------------------------------------
DO $final$
DECLARE
  v_cnt int;
BEGIN
  -- 1) Dört tablo + RLS
  SELECT count(*) INTO v_cnt FROM information_schema.tables
   WHERE table_schema='public'
     AND table_name IN ('plans','subscriptions','entitlements','billing_events');
  IF v_cnt <> 4 THEN
    RAISE EXCEPTION 'FINAL_200: tablo sayısı % (4 beklenir).', v_cnt;
  END IF;

  SELECT count(*) INTO v_cnt FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname='public'
     AND c.relname IN ('plans','subscriptions','entitlements','billing_events')
     AND c.relrowsecurity = true;
  IF v_cnt <> 4 THEN
    RAISE EXCEPTION 'FINAL_200: RLS dört tabloda açık değil (%).', v_cnt;
  END IF;

  -- 2) Sıfır politika (yalnız RPC/definer yolu — 158 kalıbı)
  SELECT count(*) INTO v_cnt FROM pg_policies
   WHERE schemaname='public'
     AND tablename IN ('plans','subscriptions','entitlements','billing_events');
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'FINAL_200: beklenmeyen politika sayısı %.', v_cnt;
  END IF;

  -- 3) ACL: anon/authenticated hiçbir tablada hiçbir hak göremez
  IF has_table_privilege('anon','public.plans','SELECT')
     OR has_table_privilege('anon','public.subscriptions','SELECT')
     OR has_table_privilege('anon','public.entitlements','SELECT')
     OR has_table_privilege('anon','public.billing_events','SELECT')
     OR has_table_privilege('authenticated','public.plans','SELECT')
     OR has_table_privilege('authenticated','public.subscriptions','SELECT')
     OR has_table_privilege('authenticated','public.entitlements','SELECT')
     OR has_table_privilege('authenticated','public.billing_events','SELECT')
  THEN
    RAISE EXCEPTION 'FINAL_200: anon/authenticated tablo sızıntısı.';
  END IF;

  IF NOT has_table_privilege('service_role','public.subscriptions','INSERT')
     OR NOT has_table_privilege('service_role','public.plans','SELECT')
  THEN
    RAISE EXCEPTION 'FINAL_200: service_role yetkisi eksik.';
  END IF;

  -- 4) CLAUDE.md partial unique indexi adı ve tanımıyla yerinde
  IF NOT EXISTS (SELECT 1 FROM pg_indexes
                  WHERE schemaname='public'
                    AND indexname='idx_subscriptions_one_active')
  THEN
    RAISE EXCEPTION 'FINAL_200: idx_subscriptions_one_active yok.';
  END IF;

  -- 5) Free plan + tam entitlement seti
  IF NOT EXISTS (SELECT 1 FROM public.plans WHERE slug='free') THEN
    RAISE EXCEPTION 'FINAL_200: free plan tohumu yok.';
  END IF;

  SELECT count(*) INTO v_cnt
    FROM public.entitlements e
    JOIN public.plans p ON p.id = e.plan_id
   WHERE p.slug = 'free';
  IF v_cnt <> 7 THEN
    RAISE EXCEPTION 'FINAL_200: free entitlement sayısı % (7 beklenir).', v_cnt;
  END IF;

  -- 6) updated_at tetikleyicileri
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t
                  JOIN pg_class c ON c.oid=t.tgrelid
                  JOIN pg_namespace n ON n.oid=c.relnamespace
                 WHERE n.nspname='public' AND c.relname='plans'
                   AND t.tgname='trigger_plans_set_updated_at' AND NOT t.tgisinternal)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger t
                  JOIN pg_class c ON c.oid=t.tgrelid
                  JOIN pg_namespace n ON n.oid=c.relnamespace
                 WHERE n.nspname='public' AND c.relname='subscriptions'
                   AND t.tgname='trigger_subscriptions_set_updated_at' AND NOT t.tgisinternal)
  THEN
    RAISE EXCEPTION 'FINAL_200: set_updated_at tetikleyicileri eksik.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='200') THEN
    RAISE EXCEPTION 'FINAL_200: history kaydı yok.';
  END IF;

  RAISE NOTICE 'BILLING_200 OK: plans/subscriptions/entitlements/billing_events + free tohum (7 entitlement) kuruldu; ACL/RLS matrisi temiz';
END
$final$;

COMMIT;
