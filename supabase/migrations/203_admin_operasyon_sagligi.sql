-- ============================================================
-- 203_admin_operasyon_sagligi.sql
-- AK-12 UYGULAMA EKSİKLERİ-3: Faz16 P10 — Operasyon sağlığı tek çekim RPC
-- ============================================================
-- AMAÇ:
--   P10 paneli için gereken küme-Geniş veriler dağınıktı: kuyruk durumu
--   (186) pano_ozeti'nin içinde ders filtresine gömülü, aktif iş listesi
--   is_ozeti'de, worker kalp atışları pano_ozeti.calisanlar içinde 3 dk
--   eşiğiyle ve ders filtresiyle sınırlı, bulk gate (133) ve ai_jobs (006)
--   için HİÇBİR admin toplulaştırma RPC'si yoktu (AK-12 envanter bulgusu).
--   Bu migration DERS FİLTRESİ OLMAYAN tek salt-okunur çekim üretir:
--     admin_operasyon_sagligi() — kuyruklar + aktif işler + kuyruk
--     genişliği + en eski bekleyen yaşı + 24s hata sayaçları/örnekleri +
--     worker kalp atışları (bayatlık bayrağıyla).
--
-- SÖZLEŞME:
--   1) STABLE SECURITY DEFINER, yalnız SELECT; hiçbir durum değiştirmez.
--   2) Kapı: ai.manage ∨ questions.approve ∨ audit.view (186 kalıbı;
--      audit.view eklenir çünkü pano operasyon izleme yüzeyidir).
--   3) Ham hata METİNLERİ yalnız 200 karaktere kırpık örnek listeler
--      halinde döner; sayaçlar her zaman vardır. Öğrenci verisi taşımaz.
--   4) Zaman pencereleri sabittir: hata örnekleri 24 saat, worker canlılık
--      eşiği 3 dakika (194 ile aynı eşik — panel iki kaynak arasında
--      tutarsız "canlı" tanımı üretmez).
--
-- ROLLBACK (yalnız açık yetki; henüz uygulanmamış ortamda):
--   DROP FUNCTION admin_operasyon_sagligi();
--   DELETE history version='203'.
-- ============================================================

BEGIN;

-- ------------------------------------------------------------
-- GUARD_203 — taban 202 + kaynak tablolar yerinde
-- ------------------------------------------------------------
DO $guard$
DECLARE v_max int;
BEGIN
  SELECT max(version::int) INTO v_max
    FROM supabase_migrations.schema_migrations;

  IF v_max IS NULL OR v_max <> 202 THEN
    RAISE EXCEPTION 'GUARD_203: taban migration 202 degil (max=%).', v_max;
  END IF;

  IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations
              WHERE version = '203') THEN
    RAISE EXCEPTION 'GUARD_203: 203 kaydı zaten var.';
  END IF;

  IF to_regclass('public.admin_toplu_denetim_kuyruk_durumu') IS NULL
     OR to_regclass('public.admin_toplu_denetim_isleri') IS NULL
     OR to_regclass('public.admin_toplu_denetim_isi_kalemleri') IS NULL
     OR to_regclass('public.admin_toplu_denetim_worker_saglik') IS NULL
     OR to_regclass('public.admin_bulk_gate_runs') IS NULL
     OR to_regclass('public.admin_bulk_gate_tasks') IS NULL
     OR to_regclass('public.ai_jobs') IS NULL
     OR to_regclass('public.ai_question_generation_dispatches') IS NULL
     OR to_regclass('public.vault_plan_recalc_queue') IS NULL
  THEN
    RAISE EXCEPTION 'GUARD_203: operasyon kaynak tablolarından biri eksik.';
  END IF;
END
$guard$;

-- ------------------------------------------------------------
-- admin_operasyon_sagligi — küme genışı, tek çekim salt-okunur pano
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_operasyon_sagligi()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '15s'
AS $$
DECLARE
  v_uid uuid;
BEGIN
  v_uid := auth.uid();
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    IF v_uid IS NULL OR NOT (
         public.has_admin_permission(v_uid, 'ai.manage')
      OR public.has_admin_permission(v_uid, 'questions.approve')
      OR public.has_admin_permission(v_uid, 'audit.view')
    ) THEN
      RAISE EXCEPTION 'Admin permission required.' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'uretilme_at', now(),

    -- 1) Kuyruk duraklatma durumları (gerçek/test) — 186 semantiği
    'kuyruklar', coalesce((
      SELECT jsonb_agg(to_jsonb(q) ORDER BY q.kuyruk)
        FROM public.admin_toplu_denetim_kuyruk_durumu q
    ), '[]'::jsonb),

    -- 2) Açık denetim motoru işleri (en yeni 12; aktif durumlar önce)
    'aktif_isler', coalesce((
      SELECT jsonb_agg(to_jsonb(j) ORDER BY
               (j.durum IN ('calisiyor','sirada','kota_bekliyor','duraklatildi')) DESC,
               j.created_at DESC)
        FROM (
          SELECT id, tur, grup, kuyruk, durum, toplam, islenen, atlanan,
                 hata, kota_mesaji, devam_at, created_at
            FROM public.admin_toplu_denetim_isleri
           WHERE durum IN ('sirada','calisiyor','kota_bekliyor','duraklatildi')
           ORDER BY created_at DESC
           LIMIT 12
        ) j
    ), '[]'::jsonb),

    -- 3) Kuyruk genişliği (anlık sayaçlar)
    'kuyruk_geninligi', jsonb_build_object(
      'ai_jobs', coalesce((
        SELECT jsonb_object_agg(j.status, j.s) FROM (
          SELECT status, count(*) AS s
            FROM public.ai_jobs
           WHERE status IN ('pending','queued','processing')
           GROUP BY status
        ) j
      ), '{}'::jsonb),
      'gate_gorevleri', coalesce((
        SELECT jsonb_object_agg(t.status, t.s) FROM (
          SELECT status, count(*) AS s
            FROM public.admin_bulk_gate_tasks
           WHERE status IN ('pending','running')
           GROUP BY status
        ) t
      ), '{}'::jsonb),
      'gate_koslari_acik', (
        SELECT count(*)::int FROM public.admin_bulk_gate_runs
         WHERE status IN ('planned','running')
      ),
      'denetim_kalemleri', coalesce((
        SELECT jsonb_object_agg(k.durum, k.s) FROM (
          SELECT durum, count(*) AS s
            FROM public.admin_toplu_denetim_isi_kalemleri
           WHERE durum IN ('bekliyor','isleniyor')
           GROUP BY durum
        ) k
      ), '{}'::jsonb),
      'recalc_bekleyen', (
        SELECT count(*)::int FROM public.vault_plan_recalc_queue
         WHERE status = 'pending'
      ),
      'dagitim_aktif', (
        SELECT count(*)::int FROM public.ai_question_generation_dispatches
         WHERE status IN ('created','dispatched','processing')
      )
    ),

    -- 4) En eski bekleyen iş yaşı (saniye; kilitlenme/birikme sinyali)
    'en_eski_bekleyen_sn', jsonb_build_object(
      'ai_job', (
        SELECT floor(extract(epoch FROM now() - min(created_at)))::bigint
          FROM public.ai_jobs
         WHERE status IN ('pending','queued')
      ),
      'gate_gorev', (
        SELECT floor(extract(epoch FROM now() - min(created_at)))::bigint
          FROM public.admin_bulk_gate_tasks
         WHERE status = 'pending'
      ),
      'denetim_kalem', (
        SELECT floor(extract(epoch FROM now() - min(created_at)))::bigint
          FROM public.admin_toplu_denetim_isi_kalemleri
         WHERE durum = 'bekliyor'
      )
    ),

    -- 5) Son 24 saat hata yüzeyi (sayı + en yeni 10 örnek, kırpık metin)
    'hatalar_24s', jsonb_build_object(
      'ai_job_hata', (
        SELECT count(*)::int FROM public.ai_jobs
         WHERE status = 'failed'
           AND coalesce(completed_at, updated_at, created_at) >= now() - interval '24 hours'
      ),
      'gate_gorev_hata', (
        SELECT count(*)::int FROM public.admin_bulk_gate_tasks
         WHERE status = 'failed'
           AND created_at >= now() - interval '24 hours'
      ),
      'gate_gorev_ornekleri', coalesce((
        SELECT jsonb_agg(t.payload
                 ORDER BY t.payload->>'created_at' DESC NULLS LAST)
          FROM (
            SELECT jsonb_build_object(
                     'gate_key', g.gate_key,
                     'error_code', g.error_code,
                     'error_message', left(g.error_message, 200),
                     'created_at', g.created_at
                   ) AS payload
              FROM public.admin_bulk_gate_tasks g
             WHERE g.status = 'failed'
               AND g.created_at >= now() - interval '24 hours'
             ORDER BY g.created_at DESC
             LIMIT 10
          ) t
      ), '[]'::jsonb),
      'denetim_kalem_hata', (
        SELECT count(*)::int FROM public.admin_toplu_denetim_isi_kalemleri
         WHERE durum = 'hata'
           AND created_at >= now() - interval '24 hours'
      ),
      'denetim_kalem_ornekleri', coalesce((
        SELECT jsonb_agg(t.payload
                 ORDER BY t.payload->>'islendigi_at' DESC NULLS LAST)
          FROM (
            SELECT jsonb_build_object(
                     'tur', j.tur,
                     'aday_kodu', k.aday_kodu,
                     'detay', left(k.detay, 200),
                     'islendigi_at', k.islendigi_at
                   ) AS payload
              FROM public.admin_toplu_denetim_isi_kalemleri k
              JOIN public.admin_toplu_denetim_isleri j ON j.id = k.job_id
             WHERE k.durum = 'hata'
               AND k.created_at >= now() - interval '24 hours'
             ORDER BY k.islendigi_at DESC NULLS LAST
             LIMIT 10
          ) t
      ), '[]'::jsonb),
      'dagitim_hata', (
        SELECT count(*)::int FROM public.ai_question_generation_dispatches
         WHERE status = 'failed'
           AND created_at >= now() - interval '24 hours'
      )
    ),

    -- 6) Worker kalp atışları (194 ile aynı 3 dk canlılık eşiği)
    'calisanlar', coalesce((
      SELECT jsonb_agg(t.payload
               ORDER BY t.payload->>'canli' DESC,
                        t.payload->>'guncellendi_at' DESC)
        FROM (
          SELECT jsonb_build_object(
                   'worker_id', s.worker_id,
                   'tur', s.tur,
                   'kuyruk', s.kuyruk,
                   'model', s.model,
                   'durum', s.durum,
                   'islenen', s.islenen,
                   'son_mesaj', left(s.son_mesaj, 200),
                   'guncellendi_at', s.guncellendi_at,
                   'canli', s.guncellendi_at > now() - interval '3 minutes'
                 ) AS payload
            FROM public.admin_toplu_denetim_worker_saglik s
           ORDER BY s.guncellendi_at DESC
           LIMIT 50
        ) t
    ), '[]'::jsonb)
  );
END;
$$;

-- ------------------------------------------------------------
-- ACL hijyeni
-- ------------------------------------------------------------
REVOKE ALL ON FUNCTION public.admin_operasyon_sagligi()
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_operasyon_sagligi()
  TO authenticated;

-- ------------------------------------------------------------
-- History — idempotent
-- ------------------------------------------------------------
INSERT INTO supabase_migrations.schema_migrations (version, name, statements)
SELECT '203', '203_admin_operasyon_sagligi', NULL
 WHERE NOT EXISTS (
   SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '203'
 );

-- ------------------------------------------------------------
-- FINAL_203 — definer + ACL + duman (permission'sız çağrı 42501)
-- ------------------------------------------------------------
DO $final$
BEGIN
  IF (SELECT count(*) FROM pg_proc pr
        JOIN pg_namespace n ON n.oid = pr.pronamespace
       WHERE n.nspname = 'public'
         AND pr.proname = 'admin_operasyon_sagligi'
         AND pr.prosecdef IS DISTINCT FROM true
         AND coalesce(array_to_string(pr.proconfig,','),'') NOT LIKE 'search_path=%') <> 0
     OR (SELECT count(*) FROM pg_proc pr
           JOIN pg_namespace n ON n.oid = pr.pronamespace
          WHERE n.nspname = 'public'
            AND pr.proname = 'admin_operasyon_sagligi') <> 1
  THEN
    RAISE EXCEPTION 'FINAL_203: definer/search_path matrisi bozuk.';
  END IF;

  IF has_function_privilege('anon','public.admin_operasyon_sagligi()','EXECUTE')
  THEN
    RAISE EXCEPTION 'FINAL_203: anon sızıntısı.';
  END IF;

  IF NOT has_function_privilege('authenticated','public.admin_operasyon_sagligi()','EXECUTE')
  THEN
    RAISE EXCEPTION 'FINAL_203: authenticated EXECUTE yok.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='203') THEN
    RAISE EXCEPTION 'FINAL_203: history kaydı yok.';
  END IF;

  RAISE NOTICE 'OPERASYON_203 OK: admin_operasyon_sagligi() kuruldu; ACL matrisi temiz';
END
$final$;

COMMIT;
