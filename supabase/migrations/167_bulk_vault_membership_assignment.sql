-- ============================================================
-- 167_bulk_vault_membership_assignment.sql
-- AK-BULK-VAULT-01 — Onaylı soruların kasalara TOPLU ÜYELİK aktarımı
-- (denetim EK B zincir-5 / UX-01 G5: preview_vault_assignment +
--  assign_vault_memberships ailesi — taslak, canlıya UYGULANMAMIŞTIR)
--
-- DURUM: TASLAK — yalnız izole disposable QA'da koşulur; canlıya
--   uygulama ayrı açık kullanıcı onayı ister (AK-BULK-VAULT-01 §6).
--
-- SÖZLEŞME KAYNAKLARI (değiştirilmez, aynen korunur):
--   051  membership tablosu + get_question_base_eligibility temelleri
--        (practice: approved+active+cevap; competition: +commercial;
--         one_v_one: +solve_time)
--   065  competition/one_v_one ≤5 aktif üye (kasa satır kilidi + trigger)
--   151  TEK KASA: uq_question_active_single_vault (aktif üyelikte soru
--        boyutunda benzersiz) — KULLANICI KARI (2026-10-29, kesin)
--   157  ACL sertleştirmesi (anon sıfır hak; yazılabilir==yazma-poli)
--   068/077  TÜKETİM: pratik DAL membership active + practice_eligible +
--        v.is_active + tip∉(competition,one_v_one); pack DAL membership
--        active + competition_eligible/one_v_one_eligible. Bu migration
--        hiçbir tüketim fonksiyonuna DOKUNMAZ.
--
-- TASARIM (yalnız EKSİK YAZMA YÜZEYİ — yeni motor YOK):
--   private.preview_vault_assignment(uuid[])  — salt-okunur önizleme
--   private.assign_vault_memberships(uuid[])  — idempotent toplu yazım
--   public.* sarmalayıcıları (038 kalıbı: SECURITY INVOKER sql,
--   search_path='') → yetki private içinde (üçlü: ai.manage ∨
--   questions.approve ∨ questions.edit — 038 evaluate üçlüsünün aynası).
--
-- HEDEF KASA BELİRLEME (sunucuda, deterministik; istemci kasa gönderMEZ):
--   aday havuzu: v.is_active ∧ v.vault_type='academic' ∧
--     v.manual_question_assignment_allowed ∧ v.allow_practice ∧
--     v.grade_level = q.grade_level ∧ v.subject_id = q.subject_id ∧
--     (v.difficulty_level = q.difficulty ∨ v.difficulty_level='mixed')
--   sıra: 1) onaylı müfredat konusu kasa konularıyla kesişen (topic_tier)
--         2) zorluk birebir (diff_tier) 3) hedef doluluk payı kalan
--         (metadata target_question_count) 4) vault_code (deterministik)
--   uygun kasa yok → 'no_suitable_vault' reddi (gizli varsayım yok).
--   weekly/placement (158) yüzeyine DOKUNULMAZ — orası ayrı akıştır.
--
-- GÜVENLİK:
--   * Yalnız approved+AKTİF soru (q.approval_status='approved' ∧
--     q.is_active) — onaylama/aktivasyon YAPMAZ, okur.
--   * Mevcut aktif üyelik varsa dokunmaz: 'already_active_membership'
--     (idempotent tekrar; 151'e saygı). Aynı kasada pasif satır varsa
--     sessiz reaktive ETMEZ: 'inactive_membership_exists' reddi.
--   * Eşzamanlılık: soru başına pg_advisory_xact_lock + unique(vault,
--     question) + 151 partial unique + 065 trigger kilidi; INSERT
--     ON CONFLICT DO NOTHING → yarışta çift satır imkânsız.
--   * Kapasite: 065 hard-limit (paket kasaları — academic seçildiği için
--     yapısal olarak girilemez); akademik hedef_ sayacı YUMUŞAK plan
--     göstergesidir (051 envanter 'excess' raporu bunu böyle tanımlar);
--     önizlemede capacity_left ile şeffaf.
--   * Denetim: başarılı her üyelik için admin_audit_log satırı
--     (aktörlü, 154 kalıbı).
--   * Ham hata sızdırma: reddedilen adaylar KOD döner (Türkçe metin
--     panel katmanında üretilir), RAISE yalnız toplu/güvenlik ihlalinde.
--
-- İDEMPOTENT: create or replace + drop trigger yok + history koruması
--   (146–151 deseni; INSERT önce, FINAL history'yi doğrular).
--
-- GERİ DÖNÜŞ (yalnız açık yetki; tek transaction):
--   DROP FUNCTION public.assign_vault_memberships(uuid[]);
--   DROP FUNCTION public.preview_vault_assignment(uuid[]);
--   DROP FUNCTION private.assign_vault_memberships(uuid[]);
--   DROP FUNCTION private.preview_vault_assignment(uuid[]);
--   DROP FUNCTION private.vault_assignment_resolve_target(uuid);
--   (Tabloya dokunulmaz; yazılmış üyelik satırları istenirse ayrı
--    data-only karar: metadata->>'via'='167_bulk_vault_membership_assignment'
--    ile filtrelenir.) history version='167' silinir.
-- ============================================================

BEGIN;

-- ------------------------------------------------------------
-- GUARD_167 — ön koşul zinciri (051/065/151/157 yerinde)
-- ------------------------------------------------------------
DO $guard$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables
                 WHERE table_schema='public' AND table_name='question_vault_memberships')
  THEN
    RAISE EXCEPTION 'GUARD_167: public.question_vault_memberships yok (051 beklenir).';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_indexes
                 WHERE schemaname='public' AND indexname='uq_question_active_single_vault')
  THEN
    RAISE EXCEPTION 'GUARD_167: 151 tek-kasa indexi yok — korunacak kısıt bulunamadı.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_trigger t
                   JOIN pg_class c ON c.oid=t.tgrelid
                   JOIN pg_namespace n ON n.oid=c.relnamespace
                  WHERE n.nspname='public' AND t.tgname='trg_vault_memberships_pack_limit')
  THEN
    RAISE EXCEPTION 'GUARD_167: 065 paket limiti triggerı eksik.';
  END IF;

  IF has_table_privilege('anon','public.question_vault_memberships','INSERT')
     OR has_table_privilege('anon','public.questions','SELECT')
  THEN
    RAISE EXCEPTION 'GUARD_167: 157 sertleştirmesi bozuk (anon hâlâ hak görebiliyor).';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='157')
  THEN
    RAISE EXCEPTION 'GUARD_167: migration history''de 157 kaydı yok.';
  END IF;
END
$guard$;

-- ------------------------------------------------------------
-- 1. HEDEF KASA ÇÖZÜCÜ (paylaşılan çekirdek — preview + assign aynı)
--    SECURITY DEFINER ebeveyninden çağrılır; kendi başına yetkisiz.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.vault_assignment_resolve_target(
  p_question_id uuid
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH q AS (
    SELECT qq.id, qq.grade_level, qq.subject_id, qq.difficulty
      FROM public.questions qq
     WHERE qq.id = p_question_id
  ),
  cand AS (
    SELECT
      v.id,
      v.vault_code,
      v.name,
      v.allow_practice,
      v.allow_competition,
      v.allow_one_v_one,
      CASE WHEN EXISTS (
        SELECT 1
          FROM public.question_vault_topics vt
         WHERE vt.vault_id = v.id
           AND vt.topic_id IN (
             SELECT cm.topic_id
               FROM public.question_curriculum_mappings cm
              WHERE cm.question_id = q.id
                AND cm.review_status = 'approved'
                AND cm.topic_id IS NOT NULL
           )
      ) THEN 1 ELSE 2 END AS topic_tier,
      CASE WHEN v.difficulty_level = q.difficulty THEN 1 ELSE 2 END AS diff_tier,
      CASE
        WHEN v.metadata ? 'target_question_count'
         AND (v.metadata->>'target_question_count') ~ '^[0-9]+$'
        THEN greatest(
               (v.metadata->>'target_question_count')::integer
               - (SELECT count(*)
                    FROM public.question_vault_memberships m
                   WHERE m.vault_id = v.id
                     AND m.membership_status = 'active'),
               0)
        ELSE NULL
      END AS capacity_left
    FROM public.question_vaults v
    JOIN q ON true
    WHERE v.is_active = true
      AND v.vault_type = 'academic'
      AND v.manual_question_assignment_allowed = true
      AND v.allow_practice = true
      AND v.grade_level = q.grade_level
      AND v.subject_id = q.subject_id
      AND (v.difficulty_level = q.difficulty OR v.difficulty_level = 'mixed')
  )
  SELECT jsonb_build_object(
    'vault_id',       c.id,
    'vault_code',     c.vault_code,
    'vault_name',     c.name,
    'match_tier',     CASE WHEN c.topic_tier = 1 THEN 'curriculum_topic' ELSE 'grade_subject_difficulty' END,
    'difficulty_tier', CASE WHEN c.diff_tier = 1 THEN 'exact' ELSE 'mixed' END,
    'capacity_left',  c.capacity_left,
    'allow_practice', c.allow_practice,
    'allow_competition', c.allow_competition,
    'allow_one_v_one', c.allow_one_v_one
  )
  FROM cand c
  ORDER BY c.topic_tier, c.diff_tier,
           CASE WHEN c.capacity_left IS NULL THEN 1
                WHEN c.capacity_left > 0 THEN 0
                ELSE 2 END,
           c.vault_code
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION private.vault_assignment_resolve_target(uuid)
  FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------
-- 2. ÖNİZLEME (salt-okunur; kilit YOK, yazma YOK)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.preview_vault_assignment(
  p_question_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid    uuid := auth.uid();
  v_ids    uuid[];
  v_qid    uuid;
  v_res    jsonb;
  v_items  jsonb := '[]'::jsonb;
  v_ready  integer := 0;
  v_exist  integer := 0;
  v_reject integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;
  IF NOT (
       private.current_user_has_admin_permission('ai.manage')
    OR private.current_user_has_admin_permission('questions.approve')
    OR private.current_user_has_admin_permission('questions.edit')
  ) THEN
    RAISE EXCEPTION 'Admin permission required.' USING ERRCODE = '42501';
  END IF;

  IF p_question_ids IS NULL
     OR array_length(p_question_ids, 1) IS NULL
     OR array_length(p_question_ids, 1) = 0
  THEN
    RAISE EXCEPTION 'At least one question id is required.' USING ERRCODE = '22023';
  END IF;

  SELECT array_agg(DISTINCT x ORDER BY x) INTO v_ids
    FROM unnest(p_question_ids) x;

  IF array_length(v_ids, 1) > 100 THEN
    RAISE EXCEPTION 'Too many question ids (max 100).' USING ERRCODE = '22023';
  END IF;

  FOREACH v_qid IN ARRAY v_ids LOOP
    v_res := NULL;

    IF NOT EXISTS (SELECT 1 FROM public.questions qq WHERE qq.id = v_qid) THEN
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'question_id', v_qid, 'status', 'rejected', 'reason', 'question_not_found'));
      v_reject := v_reject + 1;

    ELSIF NOT (SELECT qq.approval_status = 'approved'
                 FROM public.questions qq WHERE qq.id = v_qid) THEN
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'question_id', v_qid, 'status', 'rejected', 'reason', 'not_approved'));
      v_reject := v_reject + 1;

    ELSIF NOT (SELECT qq.is_active = true
                 FROM public.questions qq WHERE qq.id = v_qid) THEN
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'question_id', v_qid, 'status', 'rejected', 'reason', 'question_inactive'));
      v_reject := v_reject + 1;

    ELSIF EXISTS (
      SELECT 1 FROM public.question_vault_memberships m
       WHERE m.question_id = v_qid AND m.membership_status = 'active'
    ) THEN
      SELECT v_items || jsonb_build_array(jsonb_build_object(
        'question_id', v_qid, 'status', 'already_active_membership',
        'current_vault_code', (
          SELECT v2.vault_code
            FROM public.question_vault_memberships m2
            JOIN public.question_vaults v2 ON v2.id = m2.vault_id
           WHERE m2.question_id = v_qid AND m2.membership_status = 'active'
           LIMIT 1)))
      INTO v_items;
      v_exist := v_exist + 1;

    ELSIF NOT EXISTS (
      SELECT 1 FROM public.questions qq
       WHERE qq.id = v_qid
         AND qq.correct_answer IS NOT NULL AND btrim(qq.correct_answer) <> ''
    ) THEN
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'question_id', v_qid, 'status', 'rejected', 'reason', 'missing_correct_answer'));
      v_reject := v_reject + 1;

    ELSE
      v_res := private.vault_assignment_resolve_target(v_qid);

      IF v_res IS NULL THEN
        v_items := v_items || jsonb_build_array(jsonb_build_object(
          'question_id', v_qid, 'status', 'rejected', 'reason', 'no_suitable_vault'));
        v_reject := v_reject + 1;

      ELSE
        v_items := v_items || jsonb_build_array(
          jsonb_build_object(
            'question_id', v_qid, 'status', 'assignable',
            'target', v_res
          ) - 'allow_practice' - 'allow_competition' - 'allow_one_v_one'
        );
        v_ready := v_ready + 1;
      END IF;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'results', v_items,
    'summary', jsonb_build_object(
      'total', array_length(v_ids, 1),
      'assignable', v_ready,
      'already_active_membership', v_exist,
      'rejected', v_reject
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION private.preview_vault_assignment(uuid[])
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.preview_vault_assignment(uuid[])
  TO authenticated, service_role;

-- ------------------------------------------------------------
-- 3. ATAMA (yazma; idempotent; soru başına sonuç + audit)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.assign_vault_memberships(
  p_question_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid     uuid := auth.uid();
  v_ids     uuid[];
  v_qid     uuid;
  v_res     jsonb;
  v_target  uuid;
  v_mid     uuid;
  v_existing public.question_vault_memberships%ROWTYPE;
  v_q       public.questions%ROWTYPE;
  v_items   jsonb := '[]'::jsonb;
  v_added   integer := 0;
  v_exist   integer := 0;
  v_reject  integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;
  IF NOT (
       private.current_user_has_admin_permission('ai.manage')
    OR private.current_user_has_admin_permission('questions.approve')
    OR private.current_user_has_admin_permission('questions.edit')
  ) THEN
    RAISE EXCEPTION 'Admin permission required.' USING ERRCODE = '42501';
  END IF;

  IF p_question_ids IS NULL
     OR array_length(p_question_ids, 1) IS NULL
     OR array_length(p_question_ids, 1) = 0
  THEN
    RAISE EXCEPTION 'At least one question id is required.' USING ERRCODE = '22023';
  END IF;

  SELECT array_agg(DISTINCT x ORDER BY x) INTO v_ids
    FROM unnest(p_question_ids) x;

  IF array_length(v_ids, 1) > 100 THEN
    RAISE EXCEPTION 'Too many question ids (max 100).' USING ERRCODE = '22023';
  END IF;

  FOREACH v_qid IN ARRAY v_ids LOOP
    -- Soru başına serileştirme (eşzamanlı çift atama girişimi).
    PERFORM pg_advisory_xact_lock(
      hashtextextended('ak167:vault_assign:' || v_qid::text, 0));

    SELECT qq.* INTO v_q FROM public.questions qq WHERE qq.id = v_qid;

    IF NOT FOUND THEN
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'question_id', v_qid, 'status', 'rejected', 'reason', 'question_not_found'));
      v_reject := v_reject + 1;
      CONTINUE;
    END IF;

    IF v_q.approval_status <> 'approved' THEN
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'question_id', v_qid, 'status', 'rejected', 'reason', 'not_approved'));
      v_reject := v_reject + 1;
      CONTINUE;
    END IF;

    IF v_q.is_active IS DISTINCT FROM true THEN
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'question_id', v_qid, 'status', 'rejected', 'reason', 'question_inactive'));
      v_reject := v_reject + 1;
      CONTINUE;
    END IF;

    -- 151 tek-kasa: mevcut AKTİF üyelik → dokunma (idempotent tekrar).
    SELECT m.* INTO v_existing
      FROM public.question_vault_memberships m
     WHERE m.question_id = v_qid
       AND m.membership_status = 'active'
     FOR UPDATE;

    IF FOUND THEN
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'question_id', v_qid, 'status', 'already_active_membership',
        'current_vault_code',
        (SELECT v2.vault_code FROM public.question_vaults v2
          WHERE v2.id = v_existing.vault_id)));
      v_exist := v_exist + 1;
      CONTINUE;
    END IF;

    IF v_q.correct_answer IS NULL OR btrim(v_q.correct_answer) = '' THEN
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'question_id', v_qid, 'status', 'rejected', 'reason', 'missing_correct_answer'));
      v_reject := v_reject + 1;
      CONTINUE;
    END IF;

    v_res := private.vault_assignment_resolve_target(v_qid);

    IF v_res IS NULL THEN
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'question_id', v_qid, 'status', 'rejected', 'reason', 'no_suitable_vault'));
      v_reject := v_reject + 1;
      CONTINUE;
    END IF;

    v_target := (v_res->>'vault_id')::uuid;

    -- Aynı kasada pasif/bloke satır: sessiz reaktivasyon YOK.
    SELECT m.* INTO v_existing
      FROM public.question_vault_memberships m
     WHERE m.vault_id = v_target AND m.question_id = v_qid
     FOR UPDATE;

    IF FOUND THEN
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'question_id', v_qid, 'status', 'rejected',
        'reason', 'inactive_membership_exists'));
      v_reject := v_reject + 1;
      CONTINUE;
    END IF;

    BEGIN
      INSERT INTO public.question_vault_memberships (
        vault_id, question_id,
        membership_source, membership_status,
        practice_eligible, competition_eligible, one_v_one_eligible, exam_eligible,
        eligibility_reason, assigned_by,
        metadata
      )
      VALUES (
        v_target, v_qid,
        'manual', 'active',
        true,                                          -- allow_practice süzüldü
        v_q.commercial_use_allowed = true,             -- 051 competition temeli
        v_q.commercial_use_allowed = true
          AND v_q.estimated_solve_time_seconds IS NOT NULL
          AND v_q.estimated_solve_time_seconds > 0,    -- 051 one_v_one temeli
        false,                                         -- exam temeli tanımsız: muhafazakâr
        jsonb_build_object(
          'source_rule', '051-base-eligibility',
          'via', '167_bulk_vault_membership_assignment',
          'match_tier', v_res->>'match_tier',
          'preview_resolved', now()
        ),
        v_uid,
        jsonb_build_object('via', '167_bulk_vault_membership_assignment')
      )
      ON CONFLICT (vault_id, question_id) DO NOTHING
      RETURNING id INTO v_mid;
    EXCEPTION WHEN unique_violation THEN
      -- 151: eşzamanlı farklı-kasa ataması kazanmış → v_mid NULL kalır;
      -- raporlama aşağıdaki ortak NULL dalında tek kez yapılır.
      NULL;
    END;

    IF v_mid IS NULL THEN
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'question_id', v_qid, 'status', 'already_active_membership',
        'reason', 'concurrent_assignment'));
      v_exist := v_exist + 1;
      CONTINUE;
    END IF;

    -- Denetim — başarılı her üyelik için aktörlü satır (154 kalıbı).
    INSERT INTO public.admin_audit_log (
      actor_user_id, action_code, entity_type, entity_id,
      before_data, after_data
    )
    VALUES (
      v_uid,
      'vault_assignment.bulk_assign',
      'question',
      v_qid,
      jsonb_build_object('vault_membership_before', NULL),
      jsonb_build_object(
        'vault_id', v_target,
        'vault_code', v_res->>'vault_code',
        'match_tier', v_res->>'match_tier',
        'membership_id', v_mid
      )
    );

    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'question_id', v_qid, 'status', 'assigned',
      'vault_code', v_res->>'vault_code', 'membership_id', v_mid));
    v_added := v_added + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'results', v_items,
    'summary', jsonb_build_object(
      'total', array_length(v_ids, 1),
      'assigned', v_added,
      'already_active_membership', v_exist,
      'rejected', v_reject
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION private.assign_vault_memberships(uuid[])
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.assign_vault_memberships(uuid[])
  TO authenticated, service_role;

-- ------------------------------------------------------------
-- 4. PUBLIC SARMALAYICILAR (038 kalıbı)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.preview_vault_assignment(
  p_question_ids uuid[]
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT private.preview_vault_assignment(p_question_ids);
$$;

REVOKE ALL ON FUNCTION public.preview_vault_assignment(uuid[])
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preview_vault_assignment(uuid[])
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.assign_vault_memberships(
  p_question_ids uuid[]
)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT private.assign_vault_memberships(p_question_ids);
$$;

REVOKE ALL ON FUNCTION public.assign_vault_memberships(uuid[])
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assign_vault_memberships(uuid[])
  TO authenticated, service_role;

-- ------------------------------------------------------------
-- History — idempotent (INSERT önce; FINAL önce varlığını doğrular)
-- ------------------------------------------------------------
INSERT INTO supabase_migrations.schema_migrations (version, name, statements)
SELECT '167', '167_bulk_vault_membership_assignment', NULL
 WHERE NOT EXISTS (
   SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '167'
 );

-- ------------------------------------------------------------
-- FINAL_167 — sorgulanabilir kabuller (fail-closed)
-- ------------------------------------------------------------
DO $final$
DECLARE
  v_proc pg_proc%ROWTYPE;
BEGIN
  -- 1) Dört fonksiyon var; private ikisi DEFINER + search_path=''
  SELECT p.* INTO v_proc FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'private' AND p.proname = 'assign_vault_memberships';
  IF v_proc.oid IS NULL THEN
    RAISE EXCEPTION 'FINAL_167: private.assign_vault_memberships yok.';
  END IF;
  IF NOT v_proc.prosecdef OR NOT (v_proc.proconfig @> ARRAY['search_path=""']) THEN
    RAISE EXCEPTION 'FINAL_167: private.assign_vault_memberships DEFINER/search_path sözleşmesi bozuk.';
  END IF;

  SELECT p.* INTO v_proc FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'private' AND p.proname = 'preview_vault_assignment';
  IF v_proc.oid IS NULL THEN
    RAISE EXCEPTION 'FINAL_167: private.preview_vault_assignment yok.';
  END IF;
  IF NOT v_proc.prosecdef OR NOT (v_proc.proconfig @> ARRAY['search_path=""']) THEN
    RAISE EXCEPTION 'FINAL_167: private.preview_vault_assignment DEFINER/search_path sözleşmesi bozuk.';
  END IF;

  -- 2) ACL: authenticated çalıştırabilir, anon/anonim çalıştıramaz
  IF NOT has_function_privilege('authenticated',
        'public.assign_vault_memberships(uuid[])', 'EXECUTE')
     OR NOT has_function_privilege('authenticated',
        'public.preview_vault_assignment(uuid[])', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'FINAL_167: authenticated EXECUTE hakkı yok.';
  END IF;
  IF has_function_privilege('anon',
        'public.assign_vault_memberships(uuid[])', 'EXECUTE')
     OR has_function_privilege('anon',
        'public.preview_vault_assignment(uuid[])', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'FINAL_167: anon EXECUTE hakkı var (sızmamalıydı).';
  END IF;
  IF has_function_privilege('anon',
        'private.vault_assignment_resolve_target(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated',
        'private.vault_assignment_resolve_target(uuid)', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'FINAL_167: çözücü doğrudan çağrılabilir (yalnız iç çekirdek olmalı).';
  END IF;

  -- 3) Korunanlar yerinde
  IF NOT EXISTS (SELECT 1 FROM pg_indexes
                 WHERE schemaname='public' AND indexname='uq_question_active_single_vault')
  THEN
    RAISE EXCEPTION 'FINAL_167: 151 indexi kayboldu.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
                 WHERE n.nspname='public' AND p.proname='validate_competition_vault_member_limit')
  THEN
    RAISE EXCEPTION 'FINAL_167: 065 doğrulama fonksiyonu kayboldu.';
  END IF;

  -- 4) History kaydı
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '167') THEN
    RAISE EXCEPTION 'FINAL_167: history kaydı (version=167) yok — fail-closed.';
  END IF;
END
$final$;

COMMIT;
