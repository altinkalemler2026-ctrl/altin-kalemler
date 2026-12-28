-- ============================================================
-- 169 — HAFTALIK KASA PANELİ: TASLAK PLAN HEDEFİ OKUMA (SALT OKUMA)
-- DURUM: TASLAK — yalnız yerel QA yığınında (supabase_db_akrev)
-- uygulanmıştır; ana yerel yığına ve hosted Supabase'e
-- UYGULANMAMIŞTIR. (Operatör görevi 2026-12-02: "yalnız eksik okuma
-- bağlantısını düzelt".)
--
-- Eksik okuma bağlantısı:
--   * Haftalık kasa paneli "Hedef"i yalnız vault.metadata.
--     target_question_count üzerinden okuyordu (uretim_planlayici_list_
--     vaults, 141). 161 ile tohumlanan haftalık kasalarda bu alan YOK →
--     panel hedefi "tanımsız" gösteriyordu.
--   * Gerçek plan hedefleri 162 tablolarında (vault_plan_versions +
--     vault_subtopic_targets) duruyor; bu tablolarda FORCE RLS açık ve
--     politika yok → istemci oturumundan DOĞRUDAN okunamaz (okunamaz
--     olmaları kasıttır, gevşetilmez). vault_plan_gaps (162) yalnız
--     published planları döner → taslak planlar görünmez.
--   * Bu fonksiyon 141'in yetki kapısıyla BİREBİR aynı SECURITY DEFINER
--     kalıbını kullanır ve üç weekly kasa için hedef / aktif yerleşim /
--     plan açığı / alt konu dağılımını tek satırda döner.
--
-- Sınırlar:
--   * Yalnız SELECT; hiçbir tabloya yazmaz, plan yayınlamaz, talep
--     açmaz, soru üretmez.
--   * Etkin sürüm seçim kuralı: varsa en yüksek yayınlanmış sürüm,
--     yoksa en yüksek taslak sürüm (superseded/rejected YOK sayılır).
--   * eksik = greatest(hedef − aktif yerleşim, 0); hedef plan
--     toplamıdır (taslaksa UI "taslak" etiketiyle gösterir).
--   * total_count (164 kalıbı): istemci eksiksiz turlayabilir.
--   * "tur" (Yeni/Tekrar): her kasanın KENDİ hafta numarasının akademik
--     takvimdeki eğitim haftasına (instruction_week_number) göre
--     türetilir — p_week filtresinden BAĞIMSIZdır (p_week'siz tam turda
--     da doğru etiket gelir). Hafta takvimde yoksa "—" gösterilir.
--   * AK-WEEKLY-TRANSFER-01 (2026-12-02, ek-only): alt_konu_dagilimi
--     nesnesine "alt_konu_id" (t.subtopic_id) eklendi — panelin "Onaylı
--     Soruyu Haftalık Kasaya Aktar" önizlemesi alt konu seçimini ve
--     doğrulamasını bu kimlik üzerinden yapar. Mevcut tüketiciler
--     (haftalik-kasa sayfası, kasa-gorunum) yeni anahtarı yok sayar;
--     hedef/yerleşim/açık hesaplamaları DEĞİŞMEDİ.
-- ============================================================

CREATE OR REPLACE FUNCTION public.uretim_planlayici_list_vault_plan_targets(
  p_grade smallint DEFAULT NULL,
  p_subject uuid DEFAULT NULL,
  p_week integer DEFAULT NULL,
  p_limit integer DEFAULT 1000,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  vault_id uuid,
  vault_code text,
  week_number integer,
  difficulty_level text,
  plan_status text,
  version_no integer,
  hedef_toplam integer,
  aktif_yerlesim bigint,
  plan_acigi bigint,
  alt_konu_dagilimi jsonb,
  total_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $body$
BEGIN
  -- Yetki kapısı — 141 list_vaults:136-146 BİREBİR (daraltma/genişletme yok).
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT (
       private.current_user_has_admin_permission('ai.manage')
       OR private.current_user_has_admin_permission('questions.approve')
     )
  THEN
    RAISE EXCEPTION 'Kasa plan hedefi okuma için admin yetkisi gerekli.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    WITH yetkili AS (
      SELECT DISTINCT ON (pv.vault_id)
             pv.id, pv.vault_id, pv.version_no, pv.status
      FROM public.vault_plan_versions pv
      WHERE pv.status IN ('published', 'draft')
      ORDER BY pv.vault_id, (pv.status = 'published') DESC, pv.version_no DESC
    ),
    filtreli AS (
      SELECT v.id, v.vault_code, v.week_number::integer AS week_number,
             v.grade_level, v.subject_id, v.difficulty_level,
             y.id AS version_id, y.status, y.version_no,
             hw.starts_at AS week_starts_at,
             hw.instruction_week_number AS week_instruction_week
      FROM public.question_vaults v
      JOIN yetkili y ON y.vault_id = v.id
      -- Kasanın KENDİ haftası akademik takvimden (tür türetimi p_week
      -- filtresinden bağımsız olmalı; haftalık kasalar haftalık plandır).
      LEFT JOIN LATERAL (
        SELECT aw.starts_at, aw.instruction_week_number
        FROM public.academic_weeks aw
        WHERE aw.week = v.week_number::integer
          AND aw.academic_year = (SELECT max(aw2.academic_year) FROM public.academic_weeks aw2)
        ORDER BY aw.week
        LIMIT 1
      ) hw ON true
      WHERE v.vault_type = 'weekly'
        AND (p_grade   IS NULL OR v.grade_level = p_grade)
        AND (p_subject IS NULL OR v.subject_id  = p_subject)
        AND (p_week    IS NULL OR v.week_number = p_week)
    )
    SELECT
      f.id,
      f.vault_code,
      f.week_number,
      f.difficulty_level,
      f.status,
      f.version_no,
      ozet.hedef_toplam,
      (SELECT count(*)
         FROM public.weekly_vault_placements p
        WHERE p.vault_id = f.id
          AND p.placement_status = 'active'),
      GREATEST(
        ozet.hedef_toplam - (SELECT count(*)
                               FROM public.weekly_vault_placements p
                              WHERE p.vault_id = f.id
                                AND p.placement_status = 'active'),
        0),
      ozet.dagilim,
      count(*) OVER ()::bigint
    FROM filtreli f
    JOIN LATERAL (
      SELECT COALESCE(sum(t.question_target), 0)::integer AS hedef_toplam,
             COALESCE(
               jsonb_agg(
                 jsonb_build_object(
                   'alt_konu_id', t.subtopic_id,
                   'ad', st.name,
                   'hedef', t.question_target,
                   'tur', CASE
                     WHEN hd.first_instruction_week IS NOT NULL
                       AND hd.first_instruction_week = COALESCE(f.week_instruction_week, 0)
                       THEN 'Yeni'
                     WHEN hd.first_instruction_week IS NOT NULL
                       AND hd.first_instruction_week < COALESCE(f.week_instruction_week, 0)
                       THEN 'Tekrar'
                     ELSE '—'
                   END)
                 ORDER BY t.question_target DESC, st.name)
               FILTER (WHERE t.id IS NOT NULL),
               '[]'::jsonb) AS dagilim
      FROM public.vault_subtopic_targets t
      LEFT JOIN public.subtopics st ON st.id = t.subtopic_id
      LEFT JOIN LATERAL (
        SELECT ws.first_instruction_week
        FROM public.curriculum_subtopic_week_state(
          f.grade_level, f.subject_id, COALESCE(f.week_starts_at, CURRENT_DATE)
        ) ws
        WHERE ws.subtopic_id = t.subtopic_id
      ) hd ON true
      WHERE t.version_id = f.version_id
    ) ozet ON true
    ORDER BY f.vault_code
    LIMIT p_limit OFFSET p_offset;
END;
$body$;

-- PostgREST erişimi: yalnız oturum açmış kullanıcı + service_role
-- (anon kapalı — 141 kalıbı zaten anon'u REVOKE eder).
REVOKE ALL ON FUNCTION public.uretim_planlayici_list_vault_plan_targets(smallint, uuid, integer, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.uretim_planlayici_list_vault_plan_targets(smallint, uuid, integer, integer, integer) TO authenticated, service_role;
