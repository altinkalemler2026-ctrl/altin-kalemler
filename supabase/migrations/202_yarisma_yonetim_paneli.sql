-- ============================================================
-- 202_yarisma_yonetim_paneli.sql
-- AK-12 UYGULAMA EKSİKLERİ-2: Faz16 P8 — Yarışma yönetim paneli (DB yüzü)
-- ============================================================
-- AMAÇ:
--   competitions tablosunda RLS öğrenci-üstü okumayı kapatmıştı (019);
--   admin tarafında YARIŞMA LİSTELEME/DETAY/İPTAL RPC'si hiç yoktu
--   (canlı denetimde doğrulandı: zincirde admin_competition_* yok).
--   Bu migration P8 panelinin üç RPC'sini ve iki yeni izin kodunu üretir:
--     competitions.view   — liste + detay okuma
--     competitions.manage — iptal (yazma)
--   Yalnız super_admin rolüne tohumlanır (089 kalıbı).
--
-- SÖZLEŞME:
--   1) Kimlik auth.uid()'den; yetkisiz 42501 (073 kalıbı).
--   2) Tablolara YENİ RLS politikası/GRANT EKLENMEZ — tüm erişim
--      SECURITY DEFINER RPC üzerinden (081 RPC-only sözleşmesi).
--   3) İptal yalnız created/waiting/ready durumunda: oynanmakta olan
--      (active) yarışma iptal edilmez — oyuncu cevaplıyor olabilir;
--      abandoned/dispute akışı ayrı üründür, bu fazın kapsamı dışı.
--   4) Her iptal admin_audit_log'a yazılır (089 kalıbı).
--   5) Liste ucuz kalır: pencere (p_days) + limit/offset + tek JOIN
--      (subjects) + oyuncu sayısı alt sorgusu; ham cevap/soru metni
--      ASLA dönmez (öğrenci verisi sınırı — 095 ruhu).
--
-- İDEMPOTENT: create or replace function; izin tohumu ON CONFLICT.
--
-- ROLLBACK (yalnız açık yetki; henüz uygulanmamış ortamda):
--   DROP FUNCTION admin_yarismalar_listesi(...), admin_yarisma_detay(uuid),
--     admin_yarisma_iptal(uuid,text);
--   DELETE admin_role_permissions/admin_permissions (competitions.%);
--   DELETE history version='202'.
-- ============================================================

BEGIN;

-- ------------------------------------------------------------
-- GUARD_202 — taban 201 + yarışma şeması yerinde
-- ------------------------------------------------------------
DO $guard$
DECLARE v_max int;
BEGIN
  SELECT max(version::int) INTO v_max
    FROM supabase_migrations.schema_migrations;

  IF v_max IS NULL OR v_max <> 201 THEN
    RAISE EXCEPTION 'GUARD_202: taban migration 201 degil (max=%).', v_max;
  END IF;

  IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations
              WHERE version = '202') THEN
    RAISE EXCEPTION 'GUARD_202: 202 kaydı zaten var.';
  END IF;

  IF to_regclass('public.competitions') IS NULL
     OR to_regclass('public.competition_players') IS NULL
     OR to_regclass('public.competition_questions') IS NULL
     OR to_regclass('public.admin_audit_log') IS NULL
  THEN
    RAISE EXCEPTION 'GUARD_202: yarışma/audit tabloları eksik (019/089 beklenir).';
  END IF;

  IF to_regprocedure('public.has_admin_permission(uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'GUARD_202: has_admin_permission (013) yok.';
  END IF;
END
$guard$;

-- ------------------------------------------------------------
-- 1) İzin kodları (089 kalıbı: upsert + yalnız super_admin bağı)
-- ------------------------------------------------------------
INSERT INTO public.admin_permissions (permission_code, name, description)
VALUES
  ('competitions.view',
   'Yarışma Yönetim Paneli — Görüntüleme',
   'Tüm yarışmaları listeleyebilir ve detayını (oyuncu/soru akışı özeti) görüntüleyebilir.'),
  ('competitions.manage',
   'Yarışma Yönetim Paneli — İptal',
   'Başlamamış yarışmaları (created/waiting/ready) iptal edebilir.')
ON CONFLICT (permission_code) DO UPDATE
SET name = EXCLUDED.name,
    description = EXCLUDED.description;

INSERT INTO public.admin_role_permissions (role_id, permission_id, created_at)
SELECT ar.id, ap.id, now()
  FROM public.admin_roles ar
  JOIN public.admin_permissions ap
    ON ap.permission_code IN ('competitions.view','competitions.manage')
 WHERE ar.role_code = 'super_admin'
ON CONFLICT DO NOTHING;

-- ------------------------------------------------------------
-- 2) admin_yarismalar_listesi — filtreli admin listesi
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_yarismalar_listesi(
  p_status     text   DEFAULT NULL,
  p_subject_id uuid   DEFAULT NULL,
  p_grade      smallint DEFAULT NULL,
  p_days       integer  DEFAULT 14,
  p_limit      integer  DEFAULT 100,
  p_offset     integer  DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_days integer;
  v_limit integer;
  v_offset integer;
  v_rows jsonb;
  v_total bigint;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF NOT public.has_admin_permission(v_user, 'competitions.view') THEN
    RAISE EXCEPTION 'Missing permission: competitions.view'
      USING ERRCODE = '42501';
  END IF;

  -- Parametre sıkılaştırma (savunma katmanı; RPC yüzeyi panelindir).
  IF p_status IS NOT NULL AND p_status NOT IN
     ('created','waiting','ready','active','completed','cancelled','abandoned','disputed')
  THEN
    RAISE EXCEPTION 'Bilinmeyen yarışma durumu: %', p_status;
  END IF;

  v_days   := LEAST(365, GREATEST(1, coalesce(p_days, 14)));
  v_limit  := LEAST(200, GREATEST(1, coalesce(p_limit, 100)));
  v_offset := GREATEST(0, coalesce(p_offset, 0));

  SELECT count(*) INTO v_total
    FROM public.competitions c
   WHERE (p_status IS NULL OR c.status = p_status)
     AND (p_subject_id IS NULL OR c.subject_id = p_subject_id)
     AND (p_grade IS NULL OR c.grade_level = p_grade)
     AND c.created_at >= now() - make_interval(days => v_days);

  SELECT coalesce(jsonb_agg(row_to_json(t)::jsonb ORDER BY t.created_at DESC),
                  '[]'::jsonb)
    INTO v_rows
    FROM (
      SELECT c.id,
             c.competition_code,
             c.competition_type,
             c.grade_level,
             c.subject_id,
             s.name AS subject_name,
             c.status,
             c.question_count,
             c.current_question_order,
             c.winner_user_id,
             c.server_started_at,
             c.server_completed_at,
             c.created_at,
             (SELECT count(*)::int
                FROM public.competition_players cp
               WHERE cp.competition_id = c.id) AS player_count
        FROM public.competitions c
        LEFT JOIN public.subjects s ON s.id = c.subject_id
       WHERE (p_status IS NULL OR c.status = p_status)
         AND (p_subject_id IS NULL OR c.subject_id = p_subject_id)
         AND (p_grade IS NULL OR c.grade_level = p_grade)
         AND c.created_at >= now() - make_interval(days => v_days)
       ORDER BY c.created_at DESC
       LIMIT v_limit OFFSET v_offset
    ) t;

  RETURN jsonb_build_object(
    'rows', v_rows,
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset
  );
END;
$$;

-- ------------------------------------------------------------
-- 3) admin_yarisma_detay — tek yarışmanın operasyon özeti
--    Oyuncu skorları + soru akışı; cevap İÇERİĞİ/DOĞRU CEVAP YOK.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_yarisma_detay(
  p_competition_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_comp record;
  v_players jsonb;
  v_questions jsonb;
  v_disconnects jsonb;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF NOT public.has_admin_permission(v_user, 'competitions.view') THEN
    RAISE EXCEPTION 'Missing permission: competitions.view'
      USING ERRCODE = '42501';
  END IF;

  IF p_competition_id IS NULL THEN
    RAISE EXCEPTION 'Yarışma kimliği zorunludur.';
  END IF;

  SELECT c.id, c.competition_code, c.competition_type, c.grade_level,
         c.subject_id, s.name AS subject_name, c.status, c.question_count,
         c.current_question_order, c.winner_user_id,
         c.started_at, c.completed_at, c.server_started_at, c.server_completed_at,
         c.created_at, c.configuration
    INTO v_comp
    FROM public.competitions c
    LEFT JOIN public.subjects s ON s.id = c.subject_id
   WHERE c.id = p_competition_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Yarışma bulunamadı.';
  END IF;

  SELECT coalesce(jsonb_agg(row_to_json(p)::jsonb ORDER BY p.player_slot), '[]'::jsonb)
    INTO v_players
    FROM (
      SELECT cp.player_slot, cp.user_id, cp.status,
             cp.total_points, cp.correct_count, cp.wrong_count,
             cp.pass_count, cp.timeout_count,
             cp.joined_at, cp.ready_at, cp.finished_at
        FROM public.competition_players cp
       WHERE cp.competition_id = p_competition_id
    ) p;

  SELECT coalesce(jsonb_agg(row_to_json(q)::jsonb ORDER BY q.question_order), '[]'::jsonb)
    INTO v_questions
    FROM (
      SELECT cq.id, cq.question_order, cq.question_id, cq.difficulty,
             cq.sent_at, cq.deadline_at,
             (SELECT count(*)::int
                FROM public.competition_answers ca
               WHERE ca.competition_question_id = cq.id) AS answer_count
        FROM public.competition_questions cq
       WHERE cq.competition_id = p_competition_id
    ) q;

  SELECT coalesce(jsonb_agg(row_to_json(d)::jsonb ORDER BY d.disconnected_at DESC), '[]'::jsonb)
    INTO v_disconnects
    FROM (
      SELECT cd.user_id, cd.disconnected_at, cd.reconnected_at, cd.duration_ms
        FROM public.competition_disconnects cd
       WHERE cd.competition_id = p_competition_id
       LIMIT 50
    ) d;

  RETURN jsonb_build_object(
    'id', v_comp.id,
    'competition_code', v_comp.competition_code,
    'competition_type', v_comp.competition_type,
    'grade_level', v_comp.grade_level,
    'subject_id', v_comp.subject_id,
    'subject_name', v_comp.subject_name,
    'status', v_comp.status,
    'question_count', v_comp.question_count,
    'current_question_order', v_comp.current_question_order,
    'winner_user_id', v_comp.winner_user_id,
    'started_at', v_comp.started_at,
    'completed_at', v_comp.completed_at,
    'server_started_at', v_comp.server_started_at,
    'server_completed_at', v_comp.server_completed_at,
    'created_at', v_comp.created_at,
    'can_cancel', (v_comp.status IN ('created','waiting','ready')),
    'players', v_players,
    'questions', v_questions,
    'disconnects', v_disconnects
  );
END;
$$;

-- ------------------------------------------------------------
-- 4) admin_yarisma_iptal — yalnız created/waiting/ready + audit
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_yarisma_iptal(
  p_competition_id uuid,
  p_reason         text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_old_status text;
  v_new_status text := 'cancelled';
  v_code text;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF NOT public.has_admin_permission(v_user, 'competitions.manage') THEN
    RAISE EXCEPTION 'Missing permission: competitions.manage'
      USING ERRCODE = '42501';
  END IF;

  IF p_competition_id IS NULL THEN
    RAISE EXCEPTION 'Yarışma kimliği zorunludur.';
  END IF;

  IF p_reason IS NOT NULL AND btrim(p_reason) = '' THEN
    p_reason := NULL;
  END IF;

  -- Satır kilidi + durum kontrolü tek işlemde (çift tıklama yarışına kapalı).
  SELECT c.status, c.competition_code
    INTO v_old_status, v_code
    FROM public.competitions c
   WHERE c.id = p_competition_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Yarışma bulunamadı.';
  END IF;

  IF v_old_status NOT IN ('created','waiting','ready') THEN
    RAISE EXCEPTION 'Yalnızca başlamamış yarışmalar iptal edilebilir (mevcut durum: %).', v_old_status;
  END IF;

  UPDATE public.competitions
     SET status = v_new_status,
         completed_at = now(),
         server_completed_at = now()
   WHERE id = p_competition_id;

  INSERT INTO public.admin_audit_log (
    action_code, entity_type, entity_id, actor_user_id,
    before_data, after_data
  ) VALUES (
    'competition_cancelled',
    'competition',
    p_competition_id,
    v_user,
    jsonb_build_object('status', v_old_status, 'competition_code', v_code),
    jsonb_build_object(
      'status', v_new_status,
      'reason', coalesce(btrim(p_reason), ''),
      'cancelled_by', v_user
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'competition_id', p_competition_id,
    'status', v_new_status
  );
END;
$$;

-- ------------------------------------------------------------
-- ACL hijyeni — önce örtük PUBLIC, sonra dar grant
-- ------------------------------------------------------------
REVOKE ALL ON FUNCTION public.admin_yarismalar_listesi(text, uuid, smallint, integer, integer, integer)
  FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_yarisma_detay(uuid)
  FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_yarisma_iptal(uuid, text)
  FROM public, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.admin_yarismalar_listesi(text, uuid, smallint, integer, integer, integer)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_yarisma_detay(uuid)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_yarisma_iptal(uuid, text)
  TO authenticated;

-- ------------------------------------------------------------
-- History — idempotent
-- ------------------------------------------------------------
INSERT INTO supabase_migrations.schema_migrations (version, name, statements)
SELECT '202', '202_yarisma_yonetim_paneli', NULL
 WHERE NOT EXISTS (
   SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '202'
 );

-- ------------------------------------------------------------
-- FINAL_202 — izin + ACL matrisi
-- ------------------------------------------------------------
DO $final$
DECLARE v_cnt int;
BEGIN
  SELECT count(*) INTO v_cnt
    FROM public.admin_permissions
   WHERE permission_code IN ('competitions.view','competitions.manage');
  IF v_cnt <> 2 THEN
    RAISE EXCEPTION 'FINAL_202: izin kodları eksik (%).', v_cnt;
  END IF;

  SELECT count(*) INTO v_cnt
    FROM public.admin_role_permissions arp
    JOIN public.admin_roles ar ON ar.id = arp.role_id
    JOIN public.admin_permissions ap ON ap.id = arp.permission_id
   WHERE ar.role_code = 'super_admin'
     AND ap.permission_code IN ('competitions.view','competitions.manage');
  IF v_cnt <> 2 THEN
    RAISE EXCEPTION 'FINAL_202: super_admin bağı eksik (%).', v_cnt;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc pr
      JOIN pg_namespace n ON n.oid = pr.pronamespace
     WHERE n.nspname = 'public'
       AND pr.proname IN ('admin_yarismalar_listesi','admin_yarisma_detay','admin_yarisma_iptal')
       AND (pr.prosecdef IS DISTINCT FROM true
            OR coalesce(array_to_string(pr.proconfig,','),'') NOT LIKE 'search_path=%')
  ) OR (SELECT count(*) FROM pg_proc pr
          JOIN pg_namespace n ON n.oid = pr.pronamespace
         WHERE n.nspname = 'public'
           AND pr.proname IN ('admin_yarismalar_listesi','admin_yarisma_detay','admin_yarisma_iptal')) <> 3
  THEN
    RAISE EXCEPTION 'FINAL_202: definer/search_path matrisi bozuk.';
  END IF;

  IF NOT has_function_privilege('authenticated','public.admin_yarismalar_listesi(text,uuid,smallint,integer,integer,integer)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.admin_yarisma_detay(uuid)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.admin_yarisma_iptal(uuid,text)','EXECUTE')
  THEN
    RAISE EXCEPTION 'FINAL_202: authenticated EXECUTE eksik.';
  END IF;

  IF has_function_privilege('anon','public.admin_yarismalar_listesi(text,uuid,smallint,integer,integer,integer)','EXECUTE')
     OR has_function_privilege('anon','public.admin_yarisma_detay(uuid)','EXECUTE')
     OR has_function_privilege('anon','public.admin_yarisma_iptal(uuid,text)','EXECUTE')
  THEN
    RAISE EXCEPTION 'FINAL_202: anon sızıntısı.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='202') THEN
    RAISE EXCEPTION 'FINAL_202: history kaydı yok.';
  END IF;

  RAISE NOTICE 'YARISMA_202 OK: competitions.view/manage izinleri + liste/detay/iptal RPC''leri kuruldu; ACL matrisi temiz';
END
$final$;

COMMIT;
