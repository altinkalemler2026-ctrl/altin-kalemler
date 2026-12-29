-- ============================================================================
-- 171_weekly_vault_placement_assignment.sql
-- AK-WEEKLY-TRANSFER-01 / AK-08: HAFTALIK KASA YERLEŞİM KAPISI + TEK YAZICI
-- ============================================================================
-- KANONİK KAYNAK: drafts/ak-weekly-placement-171/171_weekly_vault_placement_
-- assignment.sql + 171c_weekly_place_authenticated_grant.sql — QA yığınında
-- (supabase_db_akrev) T01–T17 + C1–C3 ile kanıtlanmış sürümün migration
-- kaydı. Panel sözleşmesi: src/app/(admin)/admin/questions/
-- weekly-transfer-actions.ts (kapı jsonb alan adları BİREBİR korunur).
--
-- Amaç
--   1) Onaylı bir soruyu HAFTALIK kasaya yerleştiren tek yazıcı: aynı işlemde
--      hem question_vault_memberships hem weekly_vault_placements satırını
--      atomik olarak oluşturur. Hata/yeniden deneme/eşzamanlı durumda yarım ya
--      da çift kayıt kalmaz.
--   2) Haftalık uygunluk (169 semantiği: efektif ilk-I + takvim modu + QA
--      uygunluk istisnası) YERLEŞTİRME anında zorunlu kapı olur; işlenmemiş
--      alt konunun sorusu ve tatil haftasının yeni konu payı kasaya giremez.
--   3) 151 tek-aktif-kasa kuralı ve 167 akademik toplu atama yolu AYNEN
--      korunur; bu dosya 167'nin hiçbir satırını değiştirmez.
--   4) public.weekly_vault_plan_preview: 162 plan tablolarından salt-okunur
--      alt-konu hedef/yayılım/eksik okuması (169 UI'sının alt-konu bazlı
--      hali). Kapı bu okumayı plan kanıtı olarak kullanır; okunamazsa kapı
--      kararı DEĞİŞMEZ (yalnız plan_not izi).
--
-- TASLAKTAN FARKLAR (bu migration kaydı sırasında uygulanmış sıkılaştırma):
--   * public.weekly_placement_gate / weekly_subtopic_week_status /
--     weekly_subtopic_is_suitable / weekly_vault_plan_preview ve yazıcının
--     public sarmalayıcısı artık admin yetki kapısı taşır (service_role YA DA
--     ai.manage / questions.approve / questions.edit; 169 kalıbı). Kasa
--     bağlamı + yerleşim sayaçları öğrenci oturumuna açılmaz.
--     NOT: select_training_questions (172) uygunluk filtresi için
--     weekly_subtopic_is_suitable'ı KENDİ definer gövdesi içinden çağırır;
--     bu çağrı SECURITY DEFINER zinciriyle (aynı sahip) çalışır ve öğrenci
--     SELECT Training RPC'sinin mevcut yetkisiyle sınırlı kalır — filter
--     evaluate edilir, yetki kapısı private katmanda devre dışıdır.
--   * private.weekly_placement_gate (ham kapı) PUBLIC/anon'a kapalı kalır,
--     yalnız GRANT'lı rollere açıktır; panel public sarmalayıcıyı kullanır.
--   * Yazıcıya authenticated EXECUTE (171c'nin migration'a gömülü hali):
--     fail-closed iç kontroller aynen geçerlidir (auth.uid() + izin üçlüsü +
--     kapı + kilitler). 171 uygulama anında private yazıcı/kapı İSTEMCİ
--     ROLLERİNE KAPALIDIR (idempotent REVOKE — taslak dönemi drift'i dahil);
--     panel yazma yolunun authenticated private-yazar EXECUTE'u zincirde
--     SONRADAN gelen 199'un kasıtlı, FINAL'li GRANT'idir (INVOKER sarmalayıcı
--     tasarımı; 2026-12-29 ACL düzeltmesi bu katmanlamayı belgeleyen
--     yorumlarla sabitler).
--
-- Korunan davranışlar (assert edilir)
--   * weekly_vault_placements yalnız vault_type='weekly' + kapasite ≤ 200
--     (065/158 tetikleyicisi olduğu gibi durur; bu dosya onu gevşetmez).
--   * uq_question_active_single_vault (151): yazıcı bunu önceden kontrol eder,
--     indeks son sözü söyler.
--   * weekly_vault_placements_unique: idempotent tekrar çift satır üretmez.
--   * anon: hiçbir yeni nesnede hiçbir hak yok (157 matrisi korunur).
--
-- İDEMPOTENT: create or replace function + açık GRANT/REVOKE.
--   Tek istisna weekly_vault_plan_preview: Postgres CREATE OR REPLACE ile
--   dönüş tipini değiştiremediğinden bu nesne DROP/CREATE kalıbıyla
--   geçirilir (2b; QA 171'deki "cannot change return type" düzeltmesi) ve
--   dönüş şekli FINAL_171 (1b) ile kenetlenir.
-- ROLLBACK (yalnız açık yetki; bu migration UYGULANMAMIŞ ortamlar):
--   DROP FUNCTION public.place_question_in_weekly_vault(uuid,uuid,uuid,text,uuid);
--   DROP FUNCTION private.place_question_in_weekly_vault(uuid,uuid,uuid,text,uuid);
--   DROP FUNCTION public.weekly_placement_gate(uuid,uuid,uuid);
--   DROP FUNCTION private.weekly_placement_gate(uuid,uuid,uuid);
--   DROP FUNCTION public.weekly_vault_plan_preview(uuid);
--   DROP FUNCTION public.weekly_subtopic_is_suitable(smallint,uuid,uuid,integer,text);
--   DROP FUNCTION public.weekly_subtopic_week_status(smallint,uuid,uuid,integer,text);
--   DROP FUNCTION private._q171_question_subtopic(uuid,smallint,uuid);
--   DROP FUNCTION private._q171_week_context(text,smallint,uuid,uuid,integer);
--   DROP FUNCTION private._q171_suitable_from(uuid);
--   history version='171' satırı silinir. Tablo/DML değişikliği YOKTUR.
-- ============================================================================

BEGIN;

-- 168'in eski default-privilege kalıntısını temizle.
-- 171 final matrisi anon'un public tablolarda sıfır hakkını zorunlu kılar.
-- 196 bunu gelecekteki varsayılanlar için ayrıca tekrarlar.
REVOKE ALL ON TABLE public.human_review_assignments
  FROM public, anon, authenticated;

-- ------------------------------------------------------------
-- GUARD_171 — ön koşul zinciri
-- ------------------------------------------------------------
DO $guard$
DECLARE v_max int;
BEGIN
  SELECT max(version::int) INTO v_max
    FROM supabase_migrations.schema_migrations;

  IF v_max IS NULL OR v_max NOT IN (169, 170) THEN
    RAISE EXCEPTION 'GUARD_171: taban migration 169 (yer da 170) degil (max=%).', v_max;
  END IF;

  IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations
              WHERE version = '171') THEN
    RAISE EXCEPTION 'GUARD_171: 171 kaydi zaten var — yeniden uygulama GUARD disi.';
  END IF;

  -- Bağımlı taban nesneleri
  IF to_regclass('public.weekly_vault_placements') IS NULL
     OR to_regclass('public.question_vault_memberships') IS NULL
     OR to_regclass('public.question_vaults') IS NULL
     OR to_regclass('public.vault_plan_versions') IS NULL
     OR to_regclass('public.vault_subtopic_targets') IS NULL
     OR to_regclass('public.curriculum_subtopic_week_map') IS NULL
     OR to_regclass('public.academic_weeks') IS NULL
     OR to_regclass('public.admin_audit_log') IS NULL
  THEN
    RAISE EXCEPTION 'GUARD_171: bağımlı tablo(lar) eksik (158/159/160/162/013).';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_indexes
                 WHERE schemaname='public' AND indexname='uq_question_active_single_vault')
  THEN
    RAISE EXCEPTION 'GUARD_171: 151 tek-kasa indexi yok.';
  END IF;

  IF to_regprocedure('public.vault_plan_effective_first_i(text,smallint,uuid,uuid)') IS NULL
     OR to_regprocedure('private.current_user_has_admin_permission(text)') IS NULL
  THEN
    RAISE EXCEPTION 'GUARD_171: 162/013 yardımcı fonksiyonları yok.';
  END IF;

  -- 161 seed'i yerinde olmalı (3654 haftalık kasa)
  IF (SELECT count(*) FROM public.question_vaults WHERE vault_type='weekly') <> 3654 THEN
    RAISE EXCEPTION 'GUARD_171: haftalık kasa seed sayisi 3654 degil.';
  END IF;

  -- 157 matrisi: anon hâlâ hiçbir public tabloda SELECT görememeli
  IF has_table_privilege('anon','public.questions','SELECT')
     OR has_table_privilege('anon','public.question_vaults','SELECT')
  THEN
    RAISE EXCEPTION 'GUARD_171: 157 ACL matrisi bozulmuş (anon SELECT).';
  END IF;
END
$guard$;

-- ----------------------------------------------------------------------------
-- 0) Uygunluk istisnası (169 QA eklentisi) — tablo yoksa devre dışı, hata değil
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private._q171_suitable_from(p_subtopic uuid)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_i integer;
BEGIN
  SELECT suitable_from_i::integer INTO v_i
    FROM public.qa_weekly_subtopic_suitability
   WHERE subtopic_id = p_subtopic;
  RETURN v_i;
EXCEPTION WHEN undefined_table THEN
  -- Canlıda bu tablo yok: efektif ilk-I tek başına esas alınır.
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private._q171_suitable_from(uuid) FROM PUBLIC, anon;

-- ----------------------------------------------------------------------------
-- 1) Haftalık hafta-bağlamı ve uygunluk (169 preview semantiğinin tek kaynağı)
--    ASLA raise etmez; her durumda jsonb döndürür (fail-closed: allowed=false).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private._q171_week_context(
  p_year   text,
  p_grade  smallint,
  p_subject uuid,
  p_subtopic uuid,
  p_week   integer
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_kind    text;
  v_policy  text;
  v_is_i    boolean;
  v_i       smallint;
  v_days    numeric;
  v_start   date;
  v_mode    text;
  v_limit_i integer;
  v_ref_i   integer;
  v_eff     integer;
  v_suit    integer;
  v_req     integer;
  v_ok      boolean;
  v_reason  text;
  v_msg     text;
  v_note    text := '';
  v_grup    text;
BEGIN
  IF p_year IS NULL OR p_grade IS NULL OR p_subject IS NULL
     OR p_subtopic IS NULL OR p_week IS NULL THEN
    RETURN jsonb_build_object(
      'allowed', false, 'reason_code', 'girdi_eksik',
      'message', 'Yıl, sınıf, ders, alt konu ve hafta birlikte verilmeli.');
  END IF;

  SELECT aw.week_kind, aw.partial_week_policy, aw.is_instruction_week,
         aw.instruction_week_number, aw.actual_class_days, aw.starts_at
    INTO v_kind, v_policy, v_is_i, v_i, v_days, v_start
    FROM public.academic_weeks aw
   WHERE aw.academic_year = p_year AND aw.week = p_week;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'allowed', false, 'reason_code', 'takvim_satiri_yok',
      'message', format('%s yılı K%s takvim satırı yok.', p_year, p_week));
  END IF;

  -- 169 preview'ın hafta modu türetmesi (birebir aynı sırayla).
  IF p_week = 42 THEN
    v_mode := 'genel_tekrar';
    SELECT max(aw2.instruction_week_number)::integer INTO v_limit_i
      FROM public.academic_weeks aw2
     WHERE aw2.academic_year = p_year
       AND aw2.instruction_week_number IS NOT NULL;
    v_limit_i := coalesce(v_limit_i, 0);
    v_ref_i   := v_limit_i + 1;
    v_note    := 'GENEL TEKRAR: yıl sonu havuzu tüm işlenmiş I.''ları kapsar; ';
  ELSIF coalesce(v_is_i, false) = false OR v_i IS NULL THEN
    v_mode := 'tatil_tekrari';
    SELECT max(aw2.instruction_week_number)::integer INTO v_limit_i
      FROM public.academic_weeks aw2
     WHERE aw2.academic_year = p_year
       AND aw2.is_instruction_week
       AND aw2.starts_at < v_start;
    v_limit_i := coalesce(v_limit_i, 0);
    v_ref_i   := v_limit_i + 1;
    v_note    := 'TATİL: I sayacı durur; yalnız önceki I içeriği tekrar havuzundadır; ';
  ELSIF v_kind = 'partial_teaching'
        AND coalesce(v_policy, 'advance') IN ('review', 'hold') THEN
    v_mode := 'tatil_tekrari';
    v_limit_i := greatest(coalesce(v_i, 0) - 1, 0);
    v_ref_i   := coalesce(v_i, 0);
    v_note    := 'KISMİ-TEKRAR: yeni alt konu açılmaz; ';
  ELSE
    v_mode    := 'yeni_konu';
    v_limit_i := coalesce(v_i, 0);
    v_ref_i   := coalesce(v_i, 0);
  END IF;

  -- Etkin ilk-I (162 published override varsa o, yoksa 160 tabanı).
  BEGIN
    SELECT public.vault_plan_effective_first_i(
             p_year, p_grade, p_subject, p_subtopic)::integer
      INTO v_eff;
  EXCEPTION WHEN OTHERS THEN
    v_eff := NULL;
  END;

  IF v_eff IS NULL THEN
    RETURN jsonb_build_object(
      'allowed', false, 'reason_code', 'alt_konu_hafta_eslemesi_yok',
      'message', 'Alt konunun resmî ilk işleme haftası kayıtlı değil (160/162).',
      'week', p_week, 'week_kind', v_kind, 'mode', v_mode,
      'limit_i', v_limit_i, 'ref_i', v_ref_i);
  END IF;

  v_suit   := private._q171_suitable_from(p_subtopic);
  v_req    := greatest(v_eff, coalesce(v_suit, v_eff));
  v_ok     := v_req <= v_limit_i;

  IF v_ok THEN
    v_reason := 'uygun';
    v_msg    := format('Alt konu I=%s (gereken I=%s) ≤ havuz tavanı I=%s.',
                       v_eff, v_req, v_limit_i);
  ELSIF v_mode = 'tatil_tekrari' AND v_req = v_ref_i THEN
    v_reason := 'tatil_haftasinda_yeni_konu';
    v_msg    := format('K%s tatil/kısmi-tekrar haftası: I=%s daha işlenmedi; yeni konu payı 0.',
                       p_week, v_req);
  ELSE
    v_reason := 'erken_icerik';
    v_msg    := format('Alt konu için gereken I=%s > havuz tavanı I=%s (K%s).',
                       v_req, v_limit_i, p_week);
  END IF;

  v_grup := CASE
    WHEN v_req = v_ref_i THEN 'yeni_islenen'
    WHEN v_req BETWEEN least(v_ref_i - 1, v_ref_i - 3) AND greatest(v_ref_i - 1, v_ref_i - 3)
      THEN 'son_1_3_I'
    WHEN v_req BETWEEN least(v_ref_i - 4, v_ref_i - 8) AND greatest(v_ref_i - 4, v_ref_i - 8)
      THEN 'yakin_4_8_I'
    WHEN v_req <= v_ref_i - 9 THEN 'eski_9_plus_I'
    ELSE 'havuz_disi'
  END;

  RETURN jsonb_build_object(
    'allowed', v_ok,
    'reason_code', v_reason,
    'message', v_msg,
    'academic_year', p_year,
    'week', p_week,
    'week_kind', v_kind,
    'is_instruction_week', v_is_i,
    'mode', v_mode,
    'week_i', v_i,
    'ref_i', v_ref_i,
    'limit_i', v_limit_i,
    'effective_first_i', v_eff,
    'suitable_from_i', v_suit,
    'required_first_i', v_req,
    'dagitim_grubu', v_grup,
    'actual_class_days', v_days,
    'note', v_note || 'kaynak: 169 plan semantiği (171 kapısı)',
    'subtopic_id', p_subtopic);
END;
$$;

REVOKE ALL ON FUNCTION private._q171_week_context(text, smallint, uuid, uuid, integer)
  FROM PUBLIC, anon;

-- ----------------------------------------------------------------------------
-- 2) Açık yüzey: hafta durumu + tek satırlık uygunluk süzgeci
--    Yetki kapısı 169 kalıbı: service_role YA DA ai.manage/questions.approve
--    /questions.edit. Öğrenci oturumu bu iddiaları doğrudan okuyamaz.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.weekly_subtopic_week_status(
  p_grade    smallint,
  p_subject  uuid,
  p_subtopic uuid,
  p_week     integer,
  p_year     text DEFAULT '2026-2027'
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT (
       private.current_user_has_admin_permission('ai.manage')
       OR private.current_user_has_admin_permission('questions.approve')
       OR private.current_user_has_admin_permission('questions.edit')
     )
  THEN
    RAISE EXCEPTION 'Haftalık hafta durumu okuma için admin yetkisi gerekli.'
      USING ERRCODE = '42501';
  END IF;
  RETURN private._q171_week_context(p_year, p_grade, p_subject, p_subtopic, p_week);
END;
$$;

REVOKE ALL ON FUNCTION public.weekly_subtopic_week_status(smallint, uuid, uuid, integer, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.weekly_subtopic_week_status(smallint, uuid, uuid, integer, text)
  TO authenticated, service_role;

-- Kesin (strict) boolean: hiçbir koşulda NULL/istisna sızdırmaz; çözülemeyen
-- alt konu her zaman "uygunsuz" sayılır (fail-closed).
-- NOT: private.* çağrısı definer zinciriyle koşar; YETKİSİZ öğrenci çağrısı
-- 0 satır gibi davranmaz, patlar — bu yüzden bu sürüm admin kapılıdır.
-- select_training_questions (172) filtreyi private._q171_week_context
-- üzerinden KENDİ definer gövdesinde uygular (öğrenci yüzeyi ayrı).
CREATE OR REPLACE FUNCTION public.weekly_subtopic_is_suitable(
  p_grade    smallint,
  p_subject  uuid,
  p_subtopic uuid,
  p_week     integer,
  p_year     text DEFAULT '2026-2027'
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT (
       private.current_user_has_admin_permission('ai.manage')
       OR private.current_user_has_admin_permission('questions.approve')
       OR private.current_user_has_admin_permission('questions.edit')
     )
  THEN
    RAISE EXCEPTION 'Haftalık uygunluk okuma için admin yetkisi gerekli.'
      USING ERRCODE = '42501';
  END IF;
  RETURN coalesce(
    (private._q171_week_context(p_year, p_grade, p_subject, p_subtopic, p_week)
      ->> 'allowed')::boolean,
    false);
END;
$$;

REVOKE ALL ON FUNCTION public.weekly_subtopic_is_suitable(smallint, uuid, uuid, integer, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.weekly_subtopic_is_suitable(smallint, uuid, uuid, integer, text)
  TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2b) Haftalık plan önizlemesi (162 tablolarından, alt konu bazlı, salt okunur)
--     Seçim kuralı 169 ile birebir: varsa en yüksek yayınlanmış sürüm, yoksa
--     en yüksek taslak (superseded/rejected YOK sayılır).
--     Çağrıcılar: haftalık_transfer paneli (hızlı denetim), 171 kapısı (plan
--     kanıtı), 172 probe.
--
-- GEÇİŞ KALIBI (2026-12-29, AK-QA-171): Postgres CREATE OR REPLACE ile bir
-- fonksiyonun DÖNÜŞ TİPİNİ değiştirmeye izin vermez ("cannot change return
-- type of existing function"). QA yığınında (supabase_db_akrev) taslak
-- döneminden kalma weekly_vault_plan_preview(uuid) farklı bir dönüş tipi
-- taşıdığı için zincir 171'de bu hatayla duruyordu. Kalıcı çözüm: nesne
-- DROP/CREATE kalıbıyla geçirilir.
--   * Düşürme şartsız ve CASCADE'SİZdir: temiz ortamda no-op'tur; view gibi
--     gerçek bir şema bağımlılığı varsa sessizce yıkılmak yerine patlar
--     (fail-closed). plpgsql gövde çağrıları (bu dosyanın kapısı, 172, 197)
--     şema bağımlılığı ÜRETMEZ — bu yüzden DROP güvenlidir.
--   * Düşürme eski GRANT'ları da kaldırır; aşağıdaki REVOKE/GRANT satırları
--     ACL matrisini yeni nesne üzerinde birebir yeniden kurar.
--   * FINAL_171 (1b) dönüş şeklini kalıcı olarak kenetler; sapma artık
--     sessiz geçemez.
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.weekly_vault_plan_preview(uuid);

CREATE OR REPLACE FUNCTION public.weekly_vault_plan_preview(
  p_vault_id uuid
)
RETURNS TABLE (
  vault_id     uuid,
  vault_code   text,
  plan_status  text,
  version_no   integer,
  alt_konu_id  uuid,
  ad           text,
  hedef        integer,
  yerlesen     bigint,
  eksik        bigint,
  not_         text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $body$
DECLARE
  v_vault public.question_vaults%ROWTYPE;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT (
       private.current_user_has_admin_permission('ai.manage')
       OR private.current_user_has_admin_permission('questions.approve')
       OR private.current_user_has_admin_permission('questions.edit')
     )
  THEN
    RAISE EXCEPTION 'Kasa plan önizlemesi için admin yetkisi gerekli.'
      USING ERRCODE = '42501';
  END IF;

  SELECT v.* INTO v_vault FROM public.question_vaults v WHERE v.id = p_vault_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'KASA_171: kasa bulunamadı.' USING ERRCODE = 'P0002';
  END IF;

  RETURN QUERY
  WITH yetkili AS (
    SELECT DISTINCT ON (pv.vault_id) pv.id, pv.version_no, pv.status
    FROM public.vault_plan_versions pv
    WHERE pv.vault_id = p_vault_id AND pv.status IN ('published', 'draft')
    ORDER BY pv.vault_id, (pv.status = 'published') DESC, pv.version_no DESC
  )
  SELECT
    v_vault.id,
    v_vault.vault_code,
    y.status::text,
    y.version_no,
    t.subtopic_id,
    st.name,
    COALESCE(t.question_target, 0)::integer,
    (SELECT count(*)
       FROM public.weekly_vault_placements p
      WHERE p.vault_id = p_vault_id
        AND p.subtopic_id = t.subtopic_id
        AND p.placement_status = 'active'),
    GREATEST(
      COALESCE(t.question_target, 0)
      - (SELECT count(*)
           FROM public.weekly_vault_placements p
          WHERE p.vault_id = p_vault_id
            AND p.subtopic_id = t.subtopic_id
            AND p.placement_status = 'active'),
      0)::bigint,
    CASE
      WHEN y.status = 'draft'
        THEN 'TASLAK: yayınlanmamış hedef; yerleşim için bağlayıcı değil.'
      WHEN COALESCE(t.note, '') <> '' THEN t.note
      ELSE NULL
    END
  FROM yetkili y
  JOIN public.vault_subtopic_targets t ON t.version_id = y.id
  LEFT JOIN public.subtopics st ON st.id = t.subtopic_id
  ORDER BY COALESCE(t.question_target, 0) DESC, st.name NULLS LAST;

  IF NOT FOUND THEN
    RETURN QUERY
    SELECT
      v_vault.id,
      v_vault.vault_code,
      NULL::text,
      NULL::integer,
      NULL::uuid,
      NULL::text,
      NULL::integer,
      NULL::bigint,
      NULL::bigint,
      'Bu kasa için 162 plan hedefi yok.'::text;
  END IF;
END;
$body$;

REVOKE ALL ON FUNCTION public.weekly_vault_plan_preview(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.weekly_vault_plan_preview(uuid)
  TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 3) Soru → alt konu çözümü (kapının kapsam ayağı)
--    a) sorunun birincil kazanım eşlemesinin alt konusu
--    b) yoksa kazanımın teması üzerinden TEK eşleşen alt konu
--    Çözülemezse NULL → kapı fail-closed reddeder.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private._q171_question_subtopic(
  p_question_id uuid,
  p_grade       smallint,
  p_subject     uuid
)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(
    (SELECT o.subtopic_id
       FROM public.question_outcome_mappings om
       JOIN public.curriculum_outcomes o ON o.id = om.outcome_id
      WHERE om.question_id = p_question_id
        AND o.subtopic_id IS NOT NULL
      ORDER BY om.is_primary DESC NULLS LAST, om.created_at
      LIMIT 1),
    (SELECT CASE WHEN count(DISTINCT m.subtopic_id) = 1
                 THEN min(m.subtopic_id::text)::uuid
            END
       FROM public.question_outcome_mappings om
       JOIN public.curriculum_outcomes o ON o.id = om.outcome_id
       JOIN public.curriculum_subtopic_week_map m
         ON m.topic_id = o.topic_id
        AND m.academic_year = '2026-2027'
        AND m.grade_level = p_grade
        AND m.subject_id = p_subject
      WHERE om.question_id = p_question_id
        AND o.topic_id IS NOT NULL
        AND o.subtopic_id IS NULL));
$$;
REVOKE ALL ON FUNCTION private._q171_question_subtopic(uuid, smallint, uuid)
  FROM PUBLIC, anon;

-- ----------------------------------------------------------------------------
-- 4) YERLEŞTİRME KAPISI (salt okunur, fail-closed) — yazıcı ve admin ekranı
--    private.*: ham kapı (yalnız definer zinciri + GRANT'lı roller).
--    public.* : panel yüzeyi — 169 kalıbı admin yetki kapısıyla sarılı.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.weekly_placement_gate(
  p_vault_id    uuid,
  p_question_id uuid,
  p_subtopic_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_vault     public.question_vaults%ROWTYPE;
  v_q         public.questions%ROWTYPE;
  v_subtopic  uuid;
  v_ctx       jsonb;
  v_other     public.question_vault_memberships%ROWTYPE;
  v_same      public.question_vault_memberships%ROWTYPE;
  v_has_same  boolean := false;
  v_wp        public.weekly_vault_placements%ROWTYPE;
  v_has_wp    boolean := false;
  v_placed    integer;
  v_target    integer;
  v_hard_cap  integer := 200;
  v_hedef     integer;
  v_eksik     integer;
  v_in_target boolean;
  v_plan_note text;
  v_msg       text;
BEGIN
  -- Kasa ----------------------------------------------------------------
  SELECT v.* INTO v_vault FROM public.question_vaults v WHERE v.id = p_vault_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('allowed', false, 'reason_code', 'kasa_yok',
      'message', 'Kasa bulunamadı.');
  END IF;
  IF v_vault.vault_type <> 'weekly' THEN
    RETURN jsonb_build_object('allowed', false, 'reason_code', 'kasa_haftalik_degil',
      'message', format('%s kasası weekly değil (%s). Akademik kasa 167 ile atanır.',
                        v_vault.vault_code, v_vault.vault_type),
      'vault_code', v_vault.vault_code);
  END IF;
  IF v_vault.is_active IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('allowed', false, 'reason_code', 'kasa_pasif',
      'message', format('%s kasası aktif değil.', v_vault.vault_code),
      'vault_code', v_vault.vault_code);
  END IF;
  IF v_vault.week_number IS NULL OR v_vault.grade_level IS NULL
     OR v_vault.subject_id IS NULL THEN
    RETURN jsonb_build_object('allowed', false, 'reason_code', 'kasa_baglami_eksik',
      'message', 'Kasanın hafta/sınıf/ders bilgisi eksik.',
      'vault_code', v_vault.vault_code);
  END IF;

  -- Soru ------------------------------------------------------------------
  SELECT q.* INTO v_q FROM public.questions q WHERE q.id = p_question_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('allowed', false, 'reason_code', 'soru_yok',
      'message', 'Soru bulunamadı.', 'vault_code', v_vault.vault_code);
  END IF;
  IF v_q.approval_status <> 'approved' THEN
    RETURN jsonb_build_object('allowed', false, 'reason_code', 'soru_onaysiz',
      'message', format('Soru onaylı değil (durum: %s).', v_q.approval_status),
      'vault_code', v_vault.vault_code);
  END IF;
  IF v_q.is_active IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('allowed', false, 'reason_code', 'soru_pasif',
      'message', 'Soru aktif değil.', 'vault_code', v_vault.vault_code);
  END IF;
  IF v_q.correct_answer IS NULL OR btrim(v_q.correct_answer) = '' THEN
    RETURN jsonb_build_object('allowed', false, 'reason_code', 'dogru_cevap_yok',
      'message', 'Sorunun doğru cevabı yok.', 'vault_code', v_vault.vault_code);
  END IF;
  IF v_q.grade_level IS DISTINCT FROM v_vault.grade_level THEN
    RETURN jsonb_build_object('allowed', false, 'reason_code', 'sinif_uyumsuz',
      'message', format('Soru %s. sınıf, kasa %s. sınıf.',
                        v_q.grade_level, v_vault.grade_level),
      'vault_code', v_vault.vault_code);
  END IF;
  IF v_q.subject_id IS DISTINCT FROM v_vault.subject_id THEN
    RETURN jsonb_build_object('allowed', false, 'reason_code', 'ders_uyumsuz',
      'message', 'Soru ile kasa farklı derse ait.',
      'vault_code', v_vault.vault_code);
  END IF;
  IF v_vault.difficulty_level IS NOT NULL
     AND v_q.difficulty IS NOT NULL
     AND v_q.difficulty <> v_vault.difficulty_level THEN
    RETURN jsonb_build_object('allowed', false, 'reason_code', 'zorluk_uyumsuz',
      'message', format('Soru "%s", kasa "%s" zorluğunda.',
                        v_q.difficulty, v_vault.difficulty_level),
      'vault_code', v_vault.vault_code);
  END IF;

  -- Alt konu ---------------------------------------------------------------
  v_subtopic := coalesce(p_subtopic_id,
    private._q171_question_subtopic(p_question_id,
                                    v_vault.grade_level::smallint,
                                    v_vault.subject_id));
  IF v_subtopic IS NULL THEN
    RETURN jsonb_build_object('allowed', false, 'reason_code', 'alt_konu_cozulemedi',
      'message', 'Soru tek bir alt konuya çözümlenemedi; alt konu açıkça verilmeli.',
      'vault_code', v_vault.vault_code);
  END IF;

  -- Tek aktif kasa (151) -----------------------------------------------------
  SELECT m.* INTO v_other
    FROM public.question_vault_memberships m
   WHERE m.question_id = p_question_id
     AND m.membership_status = 'active'
     AND m.vault_id <> p_vault_id;
  IF FOUND THEN
    RETURN jsonb_build_object('allowed', false, 'reason_code', 'baska_kasada_aktif',
      'message', format('Soru zaten %s kasasında aktif üyelik taşıyor (151 tek kasa).',
        (SELECT v2.vault_code FROM public.question_vaults v2 WHERE v2.id = v_other.vault_id)),
      'vault_code', v_vault.vault_code,
      'current_vault_id', v_other.vault_id);
  END IF;

  -- Haftalık uygunluk kapısı (169 semantiği) ----------------------------------
  v_ctx := private._q171_week_context('2026-2027',
                                      v_vault.grade_level::smallint,
                                      v_vault.subject_id,
                                      v_subtopic,
                                      v_vault.week_number);
  IF (v_ctx->>'allowed')::boolean IS DISTINCT FROM true THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'reason_code', v_ctx->>'reason_code',
      'message', v_ctx->>'message',
      'vault_code', v_vault.vault_code,
      'subtopic_id', v_subtopic,
      'week_context', v_ctx);
  END IF;

  -- Kapasite (065/158 tetikleyicisiyle aynı tavan) ----------------------------
  SELECT count(*) INTO v_placed
    FROM public.weekly_vault_placements p
   WHERE p.vault_id = p_vault_id
     AND p.placement_status = 'active';

  v_target := coalesce(nullif(v_vault.metadata->>'target_question_count', '')::integer,
                       v_hard_cap);
  IF v_target > v_hard_cap THEN
    v_target := v_hard_cap;
  END IF;

  IF v_placed + 1 > v_hard_cap THEN
    RETURN jsonb_build_object('allowed', false, 'reason_code', 'kapasite_dolu',
      'message', format('Kasada %s aktif yerleşim var; sert tavan %s.', v_placed, v_hard_cap),
      'vault_code', v_vault.vault_code, 'aktif_yerlesim', v_placed);
  END IF;

  -- 169/162 plan hedefi bağlamı (reddetme sebebi değil, iz) -------------------
  v_in_target := NULL;
  BEGIN
    SELECT x.hedef, x.eksik, x.not_ INTO v_hedef, v_eksik, v_plan_note
      FROM public.weekly_vault_plan_preview(p_vault_id) x
     WHERE x.alt_konu_id = v_subtopic;
    IF FOUND THEN
      v_in_target := coalesce(v_hedef, 0) > 0;
    ELSE
      v_in_target := false;
      v_plan_note := coalesce(v_plan_note, 'Alt konu bu kasanın hedef listesinde değil.');
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_in_target := NULL;
    v_hedef := NULL;
    v_eksik := NULL;
    v_plan_note := format('162 hedef okunamadı: %s', SQLERRM);
  END;

  SELECT wp.* INTO v_wp
    FROM public.weekly_vault_placements wp
   WHERE wp.vault_id = p_vault_id AND wp.question_id = p_question_id;
  v_has_wp := FOUND;

  SELECT m.* INTO v_same
    FROM public.question_vault_memberships m
   WHERE m.vault_id = p_vault_id AND m.question_id = p_question_id;
  v_has_same := FOUND;

  RETURN jsonb_build_object(
    'allowed', true,
    'reason_code', 'uygun',
    'message', format('%s → %s: haftalık yerleşim uygun (%s).',
                      v_vault.vault_code, coalesce(v_q.question_code, p_question_id::text),
                      v_ctx->>'message'),
    'vault_code', v_vault.vault_code,
    'vault_week', v_vault.week_number,
    'subtopic_id', v_subtopic,
    'week_context', v_ctx,
    'plan_hedef', v_hedef,
    'plan_eksik', v_eksik,
    'hedefte', v_in_target,
    'plan_not', v_plan_note,
    'aktif_yerlesim', v_placed,
    'kasa_hedefi', v_target,
    'mevcut_umyelik', CASE WHEN v_has_same THEN v_same.membership_status END,
    'mevcut_yerlesim', CASE WHEN v_has_wp THEN v_wp.placement_status END);
END;
$$;

-- Idempotent ACL temizliği: taslak döneminden (171c öncesi) kalma olası
-- authenticated GRANT drift'i de silinir. private ham kapı yalnız DEFINER
-- public sarmalayıcı (owner hakkıyla) ve service_role üzerinden koşar;
-- hiçbir istemci rolünde EXECUTE'e ihtiyaç yoktur.
REVOKE ALL ON FUNCTION private.weekly_placement_gate(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.weekly_placement_gate(uuid, uuid, uuid)
  TO service_role;

CREATE OR REPLACE FUNCTION public.weekly_placement_gate(
  p_vault_id    uuid,
  p_question_id uuid,
  p_subtopic_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT (
       private.current_user_has_admin_permission('ai.manage')
       OR private.current_user_has_admin_permission('questions.approve')
       OR private.current_user_has_admin_permission('questions.edit')
     )
  THEN
    RAISE EXCEPTION 'Haftalık yerleşim kapısı için admin yetkisi gerekli.'
      USING ERRCODE = '42501';
  END IF;
  RETURN private.weekly_placement_gate(p_vault_id, p_question_id, p_subtopic_id);
END;
$$;

REVOKE ALL ON FUNCTION public.weekly_placement_gate(uuid, uuid, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.weekly_placement_gate(uuid, uuid, uuid)
  TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 5) YAZICI: üyelik + haftalık yerleşim TEK işlemde
--    Kapıyı advisory kilit + kasa satır kilidi ALTINDA YENİDEN koşar.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.place_question_in_weekly_vault(
  p_vault_id    uuid,
  p_question_id uuid,
  p_subtopic_id uuid DEFAULT NULL,
  p_source      text DEFAULT 'manual',
  p_actor       uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid       uuid;
  v_gate      jsonb;
  v_vault     public.question_vaults%ROWTYPE;
  v_commercial boolean := false;
  v_subtopic  uuid;
  v_mid       uuid;
  v_pid       uuid;
  v_membership text;
  v_placement  text;
  v_existing  public.question_vault_memberships%ROWTYPE;
  v_same      public.question_vault_memberships%ROWTYPE;
  v_res       jsonb;
BEGIN
  -- Çağıran ---------------------------------------------------------------
  v_uid := coalesce(p_actor, auth.uid());
  IF coalesce(auth.role(), '') <> 'service_role' THEN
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
  END IF;

  IF p_source IS NULL
     OR p_source NOT IN ('auto', 'manual', 'seed') THEN
    RAISE EXCEPTION 'placement_source auto|manual|seed olmalı (%).', p_source
      USING ERRCODE = '22023';
  END IF;

  -- Serileştirme: soru başına kilit (167 kalıbı) ---------------------------
  PERFORM pg_advisory_xact_lock(
    hashtextextended('ak171:weekly_place:' || p_question_id::text, 0));

  -- Kapı (fail-closed) ------------------------------------------------------
  v_gate := private.weekly_placement_gate(p_vault_id, p_question_id, p_subtopic_id);
  IF (v_gate->>'allowed')::boolean IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'YERLEŞİM_RED (%): %',
      v_gate->>'reason_code', coalesce(v_gate->>'message', 'kapı reddetti')
      USING ERRCODE = 'P0001';
  END IF;

  SELECT v.* INTO v_vault FROM public.question_vaults v WHERE v.id = p_vault_id;
  v_subtopic := (v_gate->>'subtopic_id')::uuid;

  SELECT coalesce(q.commercial_use_allowed, false)
    INTO v_commercial
    FROM public.questions q
   WHERE q.id = p_question_id;

  -- Kasa satırı kilidi (kapasite/eşzamanlılık; 065 F-1 kalıbı) --------------
  PERFORM 1 FROM public.question_vaults v WHERE v.id = p_vault_id FOR UPDATE;

  -- 151: başka kasada aktif üyelik (kilit altında yeniden kontrol) ----------
  SELECT m.* INTO v_existing
    FROM public.question_vault_memberships m
   WHERE m.question_id = p_question_id
     AND m.membership_status = 'active'
     AND m.vault_id <> p_vault_id
     FOR UPDATE;
  IF FOUND THEN
    RAISE EXCEPTION 'YERLEŞİM_RED (baska_kasada_aktif): soru % kasasında aktif.',
      v_existing.vault_id USING ERRCODE = 'P0001';
  END IF;

  -- Üyelik ------------------------------------------------------------------
  SELECT m.* INTO v_same
    FROM public.question_vault_memberships m
   WHERE m.vault_id = p_vault_id AND m.question_id = p_question_id
   FOR UPDATE;

  IF FOUND THEN
    IF v_same.membership_status = 'active' THEN
      v_membership := 'already_active';
      v_mid := v_same.id;
    ELSE
      RAISE EXCEPTION
        'YERLEŞİM_RED (pasif_umyelik_var): aynı kasada % durumda üyelik satırı var; sessiz reaktivasyon yok.',
        v_same.membership_status USING ERRCODE = 'P0001';
    END IF;
  ELSE
    BEGIN
      INSERT INTO public.question_vault_memberships (
        vault_id, question_id,
        membership_source, membership_status,
        practice_eligible, competition_eligible, one_v_one_eligible, exam_eligible,
        eligibility_reason, assigned_by, metadata
      )
      VALUES (
        p_vault_id, p_question_id,
        CASE WHEN p_source = 'seed' THEN 'import' ELSE 'manual' END, 'active',
        coalesce(v_vault.allow_practice, false),
        coalesce(v_vault.allow_competition, false) AND v_commercial,
        coalesce(v_vault.allow_one_v_one, false) AND v_commercial,
        coalesce(v_vault.allow_exam, false),
        jsonb_build_object(
          'source_rule', '171-vault-flags',
          'via', '171_weekly_vault_placement_assignment',
          'vault_week', v_vault.week_number,
          'subtopic_id', v_subtopic
        ),
        v_uid,
        jsonb_build_object('via', '171_weekly_vault_placement_assignment')
      )
      ON CONFLICT (vault_id, question_id) DO NOTHING
      RETURNING id INTO v_mid;
    EXCEPTION WHEN unique_violation THEN
      -- 151 eşzamanlı çakışma: başka kasa kazanmış olabilir.
      v_mid := NULL;
    END;

    IF v_mid IS NULL THEN
      RAISE EXCEPTION
        'YERLEŞİM_RED (es_zamanli_catisma): eşzamanlı atama 151 tek-kasa kuralını kazandı.'
        USING ERRCODE = 'P0001';
    END IF;
    v_membership := 'created';
  END IF;

  -- Haftalık yerleşim -------------------------------------------------------
  BEGIN
    INSERT INTO public.weekly_vault_placements (
      vault_id, question_id, subtopic_id,
      placement_source, placement_status, placed_by, metadata
    )
    VALUES (
      p_vault_id, p_question_id, v_subtopic,
      p_source, 'active', v_uid,
      jsonb_build_object(
        'via', '171_weekly_vault_placement_assignment',
        'week_context', v_gate->'week_context',
        'plan_hedef', v_gate->'plan_hedef',
        'hedefte', v_gate->'hedefte'
      )
    )
    ON CONFLICT (vault_id, question_id) DO NOTHING
    RETURNING id INTO v_pid;
  EXCEPTION WHEN unique_violation THEN
    v_pid := NULL;
  END;

  IF v_pid IS NULL THEN
    SELECT wp.id INTO v_pid
      FROM public.weekly_vault_placements wp
     WHERE wp.vault_id = p_vault_id AND wp.question_id = p_question_id;
    v_placement := 'already_active';
  ELSE
    v_placement := 'created';
  END IF;

  -- Denetim ------------------------------------------------------------------
  INSERT INTO public.admin_audit_log (
    actor_user_id, action_code, entity_type, entity_id, before_data, after_data
  )
  VALUES (
    v_uid,
    'vault_assignment.weekly_place',
    'question',
    p_question_id,
    jsonb_build_object(
      'membership', CASE WHEN v_membership = 'created' THEN NULL ELSE v_mid END,
      'placement', CASE WHEN v_placement = 'created' THEN NULL ELSE v_pid END),
    jsonb_build_object(
      'vault_id', p_vault_id,
      'vault_code', v_vault.vault_code,
      'vault_week', v_vault.week_number,
      'subtopic_id', v_subtopic,
      'membership_id', v_mid,
      'placement_id', v_pid,
      'membership_result', v_membership,
      'placement_result', v_placement,
      'source', p_source,
      'reason_code', v_gate->>'reason_code',
      'dagitim_grubu', (v_gate->'week_context')->>'dagitim_grubu')
  );

  v_res := jsonb_build_object(
    'status', CASE WHEN v_membership = 'created' OR v_placement = 'created'
                   THEN 'placed' ELSE 'already' END,
    'vault_id', p_vault_id,
    'vault_code', v_vault.vault_code,
    'vault_week', v_vault.week_number,
    'question_id', p_question_id,
    'subtopic_id', v_subtopic,
    'membership_id', v_mid,
    'membership_result', v_membership,
    'placement_id', v_pid,
    'placement_result', v_placement,
    'week_context', v_gate->'week_context',
    'hedefte', v_gate->'hedefte',
    'plan_hedef', v_gate->'plan_hedef');

  RETURN v_res;
END;
$$;

-- Idempotent ACL temizliği (2026-12-29, QA 171): taslak döneminde private
-- yazıcıya verilmiş olası PUBLIC/anon/authenticated EXECUTE drift'i
-- FROM PUBLIC, anon ile SİLİNMİYORDU (ayrı ACL entry'leridir) ve FINAL_171
-- (5) bunu yakalayıp zinciri durduruyordu. Buradaki kapanış 171 UYGULAMA
-- ANININ temiz ara durumu garanti eder; panel yazma yolu zincirin
-- SONRASINDAKİ 199'un (171c gömülü ikinci GRANT) KASITLI ve FINAL_199 ile
-- assert'li authenticated private+public EXECUTE sözleşmesidir — 171'in
-- kapanışı onu engellemez (sıra: 171 → 199). service_role erişimi korunur.
REVOKE ALL ON FUNCTION private.place_question_in_weekly_vault(uuid, uuid, uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.place_question_in_weekly_vault(uuid, uuid, uuid, text, uuid)
  TO service_role;

CREATE OR REPLACE FUNCTION public.place_question_in_weekly_vault(
  p_vault_id    uuid,
  p_question_id uuid,
  p_subtopic_id uuid DEFAULT NULL,
  p_source      text DEFAULT 'manual',
  p_actor       uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT private.place_question_in_weekly_vault(
    p_vault_id, p_question_id, p_subtopic_id, p_source, p_actor);
$$;

-- Panel oturumu (authenticated) yazıcıya erişebilir (171c); fail-closed iç
-- kontroller: auth.uid() + izin üçlüsü + kapı + kilitler aynen koşar.
-- SECURITY INVOKER zincirin BELGELENMİŞ tasarımıdır (199 başlığı): gövde,
-- çağıran rolle koşar; bu yüzden panel (authenticated) private yazıcı
-- EXECUTE'una İHTİYAÇ DUYAR ve bu hak zincirin sonraki adımı 199'da
-- kasıtlı + FINAL_199 assert'li olarak verilir (A3 E2E bunu doğrular).
-- 171 kendi anında private'ı istemci rollerinden kapalı bırakır (yukarıdaki
-- idempotent REVOKE); anon BURAYA hiçbir aşamada sahip olmaz.
REVOKE ALL ON FUNCTION public.place_question_in_weekly_vault(uuid, uuid, uuid, text, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.place_question_in_weekly_vault(uuid, uuid, uuid, text, uuid)
  TO authenticated, service_role;

-- ------------------------------------------------------------
-- History — idempotent
-- ------------------------------------------------------------
INSERT INTO supabase_migrations.schema_migrations (version, name, statements)
SELECT '171', '171_weekly_vault_placement_assignment', NULL
 WHERE NOT EXISTS (
   SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '171'
 );

-- ------------------------------------------------------------
-- FINAL_171 — fail-closed son matris
-- ------------------------------------------------------------
DO $final$
DECLARE
  v_cnt       int;
  v_retset    boolean;
  v_is_record boolean;
  v_result    text;
BEGIN
  -- 1) Nesne varlıkları
  IF to_regprocedure('private._q171_suitable_from(uuid)') IS NULL
     OR to_regprocedure('private._q171_week_context(text,smallint,uuid,uuid,integer)') IS NULL
     OR to_regprocedure('private._q171_question_subtopic(uuid,smallint,uuid)') IS NULL
     OR to_regprocedure('public.weekly_subtopic_week_status(smallint,uuid,uuid,integer,text)') IS NULL
     OR to_regprocedure('public.weekly_subtopic_is_suitable(smallint,uuid,uuid,integer,text)') IS NULL
     OR to_regprocedure('public.weekly_vault_plan_preview(uuid)') IS NULL
     OR to_regprocedure('private.weekly_placement_gate(uuid,uuid,uuid)') IS NULL
     OR to_regprocedure('public.weekly_placement_gate(uuid,uuid,uuid)') IS NULL
     OR to_regprocedure('private.place_question_in_weekly_vault(uuid,uuid,uuid,text,uuid)') IS NULL
     OR to_regprocedure('public.place_question_in_weekly_vault(uuid,uuid,uuid,text,uuid)') IS NULL
  THEN
    RAISE EXCEPTION 'FINAL_171: 171 nesne kümesi eksik.';
  END IF;

  -- 1b) weekly_vault_plan_preview DÖNÜŞ ŞEKLİ KENETİ: zincir yalnız 10
  --     kolonlu TABLE sözleşmesini kabul eder. Taslak döneminden kalma
  --     farklı dönüş tipi yukarıdaki DROP/CREATE ile silinir; herhangi bir
  --     şekilde hayatta kalırsa burada fail-closed patlar (sessiz sapma yok).
  --     KATALOG NOTU (QA 171 ölçümleri): TABLE kolonları proargmodes'ta
  --     'o' DEĞİL 't' (mode code TABLE) ile durur ({i, t×10}) ve
  --     proargnames/proallargtypes giriş argümanını ilk eleman olarak
  --     içerir. Mod dizisinden çıkarma iki kez yanılttığı için kenet artık
  --     pg_get_function_result()'ın ürettiği TAM TABLE(...) sözleşmesini
  --     birebir karşılaştırır: isim, tip ve sıra tek kesin kaynakta doğrulanır.
  --     retset + record koşulları jsonb gibi tek değerli dönüşleri ayrıca
  --     reddeder (retset=false, record=false, result='jsonb').
  SELECT p.proretset,
         p.prorettype = 'record'::regtype,
         pg_get_function_result(p.oid)
    INTO v_retset, v_is_record, v_result
    FROM pg_proc p
   WHERE p.oid = to_regprocedure('public.weekly_vault_plan_preview(uuid)');

  IF v_retset IS DISTINCT FROM TRUE
     OR v_is_record IS DISTINCT FROM TRUE
     OR v_result IS DISTINCT FROM
        'TABLE(vault_id uuid, vault_code text, plan_status text, version_no integer, alt_konu_id uuid, ad text, hedef integer, yerlesen bigint, eksik bigint, not_ text)'
  THEN
    RAISE EXCEPTION 'FINAL_171: weekly_vault_plan_preview dönüş şekli beklenen TABLE sözleşmesi değil (retset=%, record=%, result=%).',
      v_retset, v_is_record, v_result;
  END IF;

  -- 2) ACL matrisi
  IF has_function_privilege('anon','public.weekly_placement_gate(uuid,uuid,uuid)','EXECUTE')
     OR has_function_privilege('anon','public.place_question_in_weekly_vault(uuid,uuid,uuid,text,uuid)','EXECUTE')
     OR has_function_privilege('anon','public.weekly_vault_plan_preview(uuid)','EXECUTE')
     OR has_function_privilege('anon','public.weekly_subtopic_is_suitable(smallint,uuid,uuid,integer,text)','EXECUTE')
     OR has_function_privilege('anon','private.weekly_placement_gate(uuid,uuid,uuid)','EXECUTE')
     OR has_function_privilege('anon','private.place_question_in_weekly_vault(uuid,uuid,uuid,text,uuid)','EXECUTE')
  THEN
    RAISE EXCEPTION 'FINAL_171: anon EXECUTE sızıntısı.';
  END IF;

  IF NOT (has_function_privilege('authenticated','public.weekly_placement_gate(uuid,uuid,uuid)','EXECUTE')
          AND has_function_privilege('authenticated','public.place_question_in_weekly_vault(uuid,uuid,uuid,text,uuid)','EXECUTE')
          AND has_function_privilege('authenticated','public.weekly_vault_plan_preview(uuid)','EXECUTE')
          AND has_function_privilege('service_role','public.weekly_placement_gate(uuid,uuid,uuid)','EXECUTE')
          AND has_function_privilege('service_role','public.place_question_in_weekly_vault(uuid,uuid,uuid,text,uuid)','EXECUTE')
          AND has_function_privilege('service_role','private.weekly_placement_gate(uuid,uuid,uuid)','EXECUTE'))
  THEN
    RAISE EXCEPTION 'FINAL_171: authenticated/service_role GRANT eksik.';
  END IF;

  IF has_function_privilege('authenticated','private.place_question_in_weekly_vault(uuid,uuid,uuid,text,uuid)','EXECUTE')
  THEN
    RAISE EXCEPTION 'FINAL_171: private yazıcı authenticated''e açılmamalı (public sarmalayıcı üzerinden koşar).';
  END IF;

  -- 3) Korunanlar: 151 indeksi + 065/158 trigger'ları + placements RLS sıfır politika
  IF NOT EXISTS (SELECT 1 FROM pg_indexes
                 WHERE schemaname='public' AND indexname='uq_question_active_single_vault')
  THEN
    RAISE EXCEPTION 'FINAL_171: 151 indeksi kayboldu.';
  END IF;
  IF (SELECT count(*) FROM pg_trigger t
        JOIN pg_class c ON c.oid=t.tgrelid
        JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname='public'
         AND t.tgname IN ('trg_weekly_placements_limit','trg_question_vaults_weekly_type')) <> 2
  THEN
    RAISE EXCEPTION 'FINAL_171: 158 haftalık yerleşim triggerları kayboldu.';
  END IF;
  IF (SELECT relrowsecurity FROM pg_class
       WHERE oid='public.weekly_vault_placements'::regclass) IS NOT TRUE
     OR EXISTS (SELECT 1 FROM pg_policy
                WHERE polrelid='public.weekly_vault_placements'::regclass)
  THEN
    RAISE EXCEPTION 'FINAL_171: placements RLS/sıfır-politika sözleşmesi bozuldu.';
  END IF;

  -- 4) 157 matrisi: anon hiçbir public tabloda hiçbir hak taşımaz
  SELECT count(*) INTO v_cnt
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='public' AND c.relkind IN ('r','p','v')
     AND (has_table_privilege('anon',c.oid,'SELECT')
          OR has_table_privilege('anon',c.oid,'INSERT')
          OR has_table_privilege('anon',c.oid,'UPDATE')
          OR has_table_privilege('anon',c.oid,'DELETE'));
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'FINAL_171: anon hak kirligi % nesnede.', v_cnt;
  END IF;

  -- 5) history
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='171') THEN
    RAISE EXCEPTION 'FINAL_171: history kaydi yok.';
  END IF;

  RAISE NOTICE 'WEEKLY171 OK: haftalık yerleşim kapısı + tek yazıcı + plan önizleme (151/158/167/157 matrisleri korundu)';
END
$final$;

COMMIT;
