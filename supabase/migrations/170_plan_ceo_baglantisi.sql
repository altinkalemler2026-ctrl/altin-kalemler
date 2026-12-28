-- ============================================================
-- 170_plan_ceo_baglantisi.sql  (TASLAK — yalnız QA akrev üzerinde uygulandı)
--
-- AMAÇ (operatör görevi 2026-12-02, dört madde):
--  1) Alt konu hedefini planlayıcıya bağla + açık talep/denetim adayı göster
--     → admin_uretim_baglam (salt-okunur jsonb; 169'un plan sürümü mantığı).
--  2) Planlamayı öğrenciye açılma kararından ayır:
--     preview_uretim_planlayici_scope_rows ve uretim_planlayici_save_plan
--     yeniden tanımlanır; allow_* kullanım bayrağı kontrolü KALDIRILIR
--     (öğrenciye açılma ayrı yerleşim/activation kapısıdır — 040/068/171).
--     Tanımlar QA+ANA DB'de baytsal aynı pg_get_functiondef'ten alınmıştır
--     (md5 doğrulandı); tek差异 silinen bayrak bloğudur.
--     Ayrıca: curriculum_outcomes SELECT yetkisi authenticated'e (política
--     zaten "read active" mevcuttu — yalnız GRANT eksikti, 169 kalıbı).
--  3) Talep ↔ CEO görevi bağı metadata jsonb üzerinde (DDL yok):
--     admin_attach_ceo_task   — yalnız approved ve henüz bağlı değilse yazar
--                               (çift tıklama/yeniden deneme ikinci görevi
--                               bağlamaz; FOR UPDATE + koşullu UPDATE).
--     admin_update_ceo_task_state — durum/gerekçe günceller, görev yoksa hata.
--  4) Aday→talep bağı: register_candidate_md_batch payload'ında talep
--     anahtarı YOK; intake sonrası admin_link_staging_to_request ile
--     (yalnız boş linklere yazar) denetim hattı aynı talebe bağlanır.
-- ============================================================

BEGIN;

-- ------------------------------------------------------------
-- 2b) Kazanım okuma yetkisi: politika zaten var (is_active), GRANT eksikti.
--     Kapsam: yalnız SELECT, yalnız aktif satırlar, topics/subtopics kalıbı.
-- ------------------------------------------------------------
GRANT SELECT ON public.curriculum_outcomes TO authenticated;

-- ---- preview_uretim_planlayici_scope_rows (170 AYRIM ile yeniden tanım) ----
CREATE OR REPLACE FUNCTION public.preview_uretim_planlayici_scope_rows(p_vault_id uuid, p_stock_scope text DEFAULT 'weekly_competition'::text, p_inventory_scope text DEFAULT 'practice'::text, p_week_from integer DEFAULT 1, p_week_to integer DEFAULT 1, p_grades smallint[] DEFAULT NULL::smallint[], p_subject_ids uuid[] DEFAULT NULL::uuid[], p_topic_ids uuid[] DEFAULT NULL::uuid[], p_subtopic_ids uuid[] DEFAULT NULL::uuid[], p_outcome_ids uuid[] DEFAULT NULL::uuid[], p_difficulties text[] DEFAULT NULL::text[], p_curriculum_version_id uuid DEFAULT NULL::uuid, p_target_override integer DEFAULT NULL::integer, p_active_student_count integer DEFAULT 0, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_vault record;
  v_policy record;
  v_policy_source text;
  v_weekly_questions integer;
  v_repeat_weeks integer;
  v_safety numeric;
  v_diversity_weight numeric;
  v_floor integer;
  v_batch integer;
  v_current_ratio numeric;
  v_review_ratio numeric;

  v_diversity numeric;
  v_base numeric;
  v_dynamic integer;
  v_defined_target integer := 0;
  v_is_active boolean := false;
  v_activation_target integer := 0;
  v_final integer;
  v_override_applied integer := 0;
  v_actual integer := 0;
  v_shortage integer;
  v_excess integer;
  v_current_target integer;
  v_review_target integer;
  v_generation integer;
  v_gen_current integer;
  v_gen_review integer;

  v_set_filtered boolean := false;

  v_limit integer;

  v_row record;
  v_row_index integer := 0;
  v_rows_out jsonb := '[]'::jsonb;
  v_total_rows integer := 0;
  v_truncated boolean := false;

  v_row_total integer;
  v_row_kasali integer;
  v_row_kasasiz integer;
  v_row_target integer;
  v_row_target_basis text;
  v_row_shortage integer;
  v_row_coverable integer;
  v_row_new_need integer;
  v_row_recommended integer;
  v_row_mapping_basis text;
  v_row_note text;
  v_aday_total integer;
  v_aday_validating integer;
  v_aday_review integer;

  v_set record;
  v_set_stg integer;
  v_jobs integer := 0;
BEGIN
  -- ------------------------------------------------------------
  -- Yetki (fail-closed): service_role VEYA planner izni.
  -- ------------------------------------------------------------
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT (
       private.current_user_has_admin_permission('ai.manage')
       OR private.current_user_has_admin_permission('questions.approve')
     )
  THEN
    RAISE EXCEPTION 'Üretim planlayıcı için admin yetkisi gerekli.'
      USING ERRCODE = '42501';
  END IF;

  -- ------------------------------------------------------------
  -- Kasa: KULLANICI SEÇİMİ.
  -- ------------------------------------------------------------
  IF p_vault_id IS NULL THEN
    RAISE EXCEPTION 'Kasa (vault) seçimi gerekli.'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_vault
  FROM public.question_vaults v
  WHERE v.id = p_vault_id
    AND v.is_active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Aktif kasa bulunamadı.'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_stock_scope NOT IN ('weekly_competition','rewarded_competition','training') THEN
    RAISE EXCEPTION 'Geçersiz stok kapsamı.'
      USING ERRCODE = 'P0001';
  END IF;
  IF p_inventory_scope NOT IN ('practice','competition','one_v_one','exam') THEN
    RAISE EXCEPTION 'Geçersiz kasa/kullanım kapsamı.'
      USING ERRCODE = 'P0001';
  END IF;
  -- 170 AYRIM: kullanım bayrağı (allow_*) planlama/önizleme/kayıtta ARANMAZ;
  -- öğrenciye açılma ayrı activation/yerleşim adımının kapısıdır.

  IF p_grades IS NOT NULL AND EXISTS (
    SELECT 1 FROM unnest(p_grades) AS gg(g)
    WHERE gg.g IS NULL OR gg.g < 1 OR gg.g > 12
  ) THEN
    RAISE EXCEPTION 'Geçersiz sınıf listesi (1-12).'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_difficulties IS NOT NULL AND EXISTS (
    SELECT 1 FROM unnest(p_difficulties) AS dd(d)
    WHERE dd.d IS NULL OR dd.d NOT IN ('easy','medium','hard','mixed')
  ) THEN
    RAISE EXCEPTION 'Geçersiz zorluk listesi.'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_subject_ids IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM unnest(p_subject_ids) AS ss(id) WHERE ss.id IS NULL) THEN
      RAISE EXCEPTION 'Geçersiz ders listesi.' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (
      SELECT 1 FROM unnest(p_subject_ids) AS ss(id)
      WHERE NOT EXISTS (SELECT 1 FROM public.subjects x WHERE x.id = ss.id)
    ) THEN
      RAISE EXCEPTION 'Seçilen dersten biri bulunamadı.' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF p_topic_ids IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM unnest(p_topic_ids) AS tt(id) WHERE tt.id IS NULL) THEN
      RAISE EXCEPTION 'Geçersiz konu listesi.' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (
      SELECT 1 FROM unnest(p_topic_ids) AS tt(id)
      WHERE NOT EXISTS (SELECT 1 FROM public.topics x WHERE x.id = tt.id)
    ) THEN
      RAISE EXCEPTION 'Seçilen konulardan biri bulunamadı.' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF p_subtopic_ids IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM unnest(p_subtopic_ids) AS st(id) WHERE st.id IS NULL) THEN
      RAISE EXCEPTION 'Geçersiz alt konu listesi.' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (
      SELECT 1 FROM unnest(p_subtopic_ids) AS st(id)
      WHERE NOT EXISTS (SELECT 1 FROM public.subtopics x WHERE x.id = st.id)
    ) THEN
      RAISE EXCEPTION 'Seçilen alt konulardan biri bulunamadı.' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF p_outcome_ids IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM unnest(p_outcome_ids) AS oo(id) WHERE oo.id IS NULL) THEN
      RAISE EXCEPTION 'Geçersiz kazanım listesi.' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (
      SELECT 1 FROM unnest(p_outcome_ids) AS oo(id)
      WHERE NOT EXISTS (SELECT 1 FROM public.curriculum_outcomes x WHERE x.id = oo.id)
    ) THEN
      RAISE EXCEPTION 'Seçilen kazanumlardan biri bulunamadı.' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF p_target_override IS NOT NULL AND p_target_override <= 0 THEN
    RAISE EXCEPTION 'Geçersiz hedef (target_override).'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_week_from IS NULL OR p_week_from < 0 OR p_week_from > 52 THEN
    RAISE EXCEPTION 'Geçersiz hafta aralığı.'
      USING ERRCODE = 'P0001';
  END IF;
  IF COALESCE(p_week_to, p_week_from) < p_week_from
     OR COALESCE(p_week_to, p_week_from) > p_week_from + 52 THEN
    RAISE EXCEPTION 'Geçersiz hafta aralığı.'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_active_student_count IS NULL OR p_active_student_count < 0 THEN
    RAISE EXCEPTION 'Geçersiz aktif öğrenci sayısı.'
      USING ERRCODE = 'P0001';
  END IF;

  v_limit := COALESCE(p_limit, 50);
  IF v_limit < 1 THEN
    v_limit := 50;
  END IF;
  v_limit := LEAST(v_limit, 200);

  -- ------------------------------------------------------------
  -- Policy + 057/136 FORMÜL AYNASI (birebir korunur).
  -- Policy kaydı yoksa 057 tablo DEFAULT'leri "önerilen varsayılan"
  -- etiketiyle kullanılır; kayıt AÇILMAZ (STABLE yazmasız).
  -- ------------------------------------------------------------
  SELECT * INTO v_policy
  FROM public.question_vault_demand_policies p
  WHERE p.vault_id = p_vault_id
    AND p.is_active = true
  ORDER BY p.created_at DESC
  LIMIT 1;

  IF FOUND THEN
    v_policy_source := 'saved_policy';
    v_weekly_questions := v_policy.weekly_questions_per_student;
    v_repeat_weeks := v_policy.target_repeat_weeks;
    v_safety := v_policy.safety_factor;
    v_diversity_weight := v_policy.user_diversity_weight;
    v_floor := v_policy.minimum_inventory_floor;
    v_batch := v_policy.generation_batch_size;
    v_current_ratio := v_policy.current_content_ratio;
    v_review_ratio := v_policy.review_content_ratio;
  ELSE
    v_policy_source := 'recommended_default';
    v_weekly_questions := 20;
    v_repeat_weeks := 8;
    v_safety := 1.250;
    v_diversity_weight := 0.250;
    v_floor := 100;
    v_batch := 20;
    v_current_ratio := 0.700;
    v_review_ratio := 0.300;
  END IF;

  v_diversity := round(
    1 + log(10::numeric, GREATEST(COALESCE(p_active_student_count, 0) + 1, 1)::numeric)
        * v_diversity_weight,
    4
  );

  v_base := v_weekly_questions::numeric * v_repeat_weeks::numeric;

  v_dynamic := ceil(v_base * v_diversity * v_safety)::integer;
  v_dynamic := GREATEST(v_dynamic, v_floor);

  -- DEFINED VAULT TARGET: vault.metadata.target_question_count
  -- (057 DB-applied tanım aynası; 136:228-236 ile aynı).
  SELECT CASE
    WHEN v_vault.metadata ? 'target_question_count'
         AND (v_vault.metadata ->> 'target_question_count') ~ '^[0-9]+$'
    THEN (v_vault.metadata ->> 'target_question_count')::integer
    ELSE 0
  END
  INTO v_defined_target;

  -- ACTIVE WINDOW (bant varyantı; 136:242-259 aynası; çarpan yok).
  SELECT EXISTS (
    SELECT 1
    FROM public.question_vault_activation_windows w
    WHERE w.vault_id = p_vault_id
      AND w.is_enabled = true
      AND EXISTS (
        SELECT 1
        FROM generate_series(
          COALESCE(p_week_from, 1),
          COALESCE(p_week_to, COALESCE(p_week_from, 1))
        ) AS g(wk)
        WHERE w.start_week <= g.wk
          AND g.wk < w.end_week
      )
  )
  INTO v_is_active;

  v_activation_target := CASE WHEN v_is_active THEN v_defined_target ELSE 0 END;

  v_set_filtered :=
       (p_topic_ids IS NOT NULL AND cardinality(p_topic_ids) > 0)
    OR (p_subtopic_ids IS NOT NULL AND cardinality(p_subtopic_ids) > 0)
    OR (p_outcome_ids IS NOT NULL AND cardinality(p_outcome_ids) > 0);

  v_final := GREATEST(v_dynamic, v_defined_target, v_floor);

  -- Override KASA TOPLAMINA yalnız alt kapsam filtresi YOKKEN
  -- uygulanır (136:273-286 aynası); alt kapsam seçiliyken override
  -- satır bazında uygulanır (300/floor kırpması alt kapsamda yok).
  IF p_target_override IS NOT NULL AND p_target_override > 0
     AND NOT v_set_filtered THEN
    v_override_applied := p_target_override;
    IF p_stock_scope = 'weekly_competition' AND v_override_applied < 300 THEN
      v_override_applied := 300;
    END IF;
    IF v_override_applied < v_floor THEN
      v_override_applied := v_floor;
    END IF;
    v_final := GREATEST(v_final, v_override_applied);
  END IF;

  -- Kasa TOPLAM uygun üyelik (057:782-808 aynası; 136:291-303).
  SELECT count(*)::integer
  INTO v_actual
  FROM public.question_vault_memberships m
  WHERE m.vault_id = p_vault_id
    AND m.membership_status = 'active'
    AND (
      (p_inventory_scope = 'practice' AND m.practice_eligible = true)
      OR (p_inventory_scope = 'competition' AND m.competition_eligible = true)
      OR (p_inventory_scope = 'one_v_one' AND m.one_v_one_eligible = true)
      OR (p_inventory_scope = 'exam' AND m.exam_eligible = true)
    );

  v_shortage := GREATEST(v_final - v_actual, 0);
  v_excess := GREATEST(v_actual - v_final, 0);

  v_current_target := ceil(v_final * v_current_ratio)::integer;
  v_review_target := GREATEST(v_final - v_current_target, 0);

  IF v_shortage > 0 THEN
    v_generation := ceil(v_shortage::numeric / v_batch::numeric)::integer * v_batch;
  ELSE
    v_generation := 0;
  END IF;

  v_gen_current := ceil(v_generation * v_current_ratio)::integer;
  v_gen_review := GREATEST(v_generation - v_gen_current, 0);

  -- ------------------------------------------------------------
  -- Satır kümesi: Kartezyen çarpım; NULL/boş liste = wildcard.
  -- Tavan: p_limit (1..200). Önce TOPLAM satır sayısı sayılır;
  -- fazlası kesilip 'truncated' işaretlenir (uydurma yok).
  -- ------------------------------------------------------------
  SELECT count(*)::integer
  INTO v_total_rows
  FROM (
    SELECT g.g AS g, ss.s AS s, tt.t AS t, st.su AS su, oo.o AS o, dd.d AS d
    FROM unnest(COALESCE(p_grades, ARRAY[NULL]::smallint[])) AS g(g)
    CROSS JOIN unnest(COALESCE(p_subject_ids, ARRAY[NULL]::uuid[])) AS ss(s)
    CROSS JOIN unnest(COALESCE(p_topic_ids, ARRAY[NULL]::uuid[])) AS tt(t)
    CROSS JOIN unnest(COALESCE(p_subtopic_ids, ARRAY[NULL]::uuid[])) AS st(su)
    CROSS JOIN unnest(COALESCE(p_outcome_ids, ARRAY[NULL]::uuid[])) AS oo(o)
    CROSS JOIN unnest(COALESCE(p_difficulties, ARRAY[NULL]::text[])) AS dd(d)
  ) AS src;

  FOR v_row IN
    SELECT src.g, src.s, src.t, src.su, src.o, src.d
    FROM (
      SELECT g.g AS g, ss.s AS s, tt.t AS t, st.su AS su, oo.o AS o, dd.d AS d
      FROM unnest(COALESCE(p_grades, ARRAY[NULL]::smallint[])) AS g(g)
      CROSS JOIN unnest(COALESCE(p_subject_ids, ARRAY[NULL]::uuid[])) AS ss(s)
      CROSS JOIN unnest(COALESCE(p_topic_ids, ARRAY[NULL]::uuid[])) AS tt(t)
      CROSS JOIN unnest(COALESCE(p_subtopic_ids, ARRAY[NULL]::uuid[])) AS st(su)
      CROSS JOIN unnest(COALESCE(p_outcome_ids, ARRAY[NULL]::uuid[])) AS oo(o)
      CROSS JOIN unnest(COALESCE(p_difficulties, ARRAY[NULL]::text[])) AS dd(d)
    ) AS src
    ORDER BY src.g NULLS LAST, src.s NULLS LAST, src.t NULLS LAST,
             src.su NULLS LAST, src.o NULLS LAST, src.d NULLS LAST
    LIMIT v_limit
  LOOP
    v_row_index := v_row_index + 1;

    -- 1) Satır bazlı gerçek stok — 136:335-386 sayım sözleşmesinin
    --    çoklu-kapsam genelleştirmesi. DISTINCT question_id; üyelik
    --    KULLANICININ SEÇTİĞİ kasada aranır (gizli kasa seçimi yok).
    SELECT
      count(DISTINCT q.id)::integer,
      count(DISTINCT q.id) FILTER (WHERE m.id IS NOT NULL)::integer
    INTO v_row_total, v_row_kasali
    FROM public.questions q
    LEFT JOIN public.question_vault_memberships m
      ON m.question_id = q.id
     AND m.vault_id = p_vault_id
     AND m.membership_status = 'active'
     AND (
       (p_inventory_scope = 'practice' AND m.practice_eligible = true)
       OR (p_inventory_scope = 'competition' AND m.competition_eligible = true)
       OR (p_inventory_scope = 'one_v_one' AND m.one_v_one_eligible = true)
       OR (p_inventory_scope = 'exam' AND m.exam_eligible = true)
     )
    WHERE q.is_active = true
      AND q.approval_status = 'approved'
      AND (v_row.g IS NULL OR q.grade_level = v_row.g)
      AND (v_row.s IS NULL OR q.subject_id = v_row.s)
      AND (v_row.d IS NULL OR q.difficulty = v_row.d)
      AND (
        (v_row.o IS NOT NULL AND EXISTS (
          SELECT 1
          FROM public.question_outcome_mappings qom
          JOIN public.curriculum_outcomes co ON co.id = qom.outcome_id
          WHERE qom.question_id = q.id
            AND qom.outcome_id = v_row.o
            AND qom.review_status = 'approved'
            AND (p_curriculum_version_id IS NULL
                 OR co.curriculum_version_id = p_curriculum_version_id)
        ))
        OR (v_row.o IS NULL AND v_row.su IS NOT NULL AND EXISTS (
          SELECT 1
          FROM public.question_curriculum_mappings qcm
          WHERE qcm.question_id = q.id
            AND qcm.subtopic_id = v_row.su
            AND qcm.review_status = 'approved'
            AND (p_curriculum_version_id IS NULL
                 OR qcm.curriculum_version_id = p_curriculum_version_id)
        ))
        OR (v_row.o IS NULL AND v_row.su IS NULL AND v_row.t IS NOT NULL AND EXISTS (
          SELECT 1
          FROM public.question_curriculum_mappings qcm
          WHERE qcm.question_id = q.id
            AND qcm.topic_id = v_row.t
            AND qcm.review_status = 'approved'
            AND (p_curriculum_version_id IS NULL
                 OR qcm.curriculum_version_id = p_curriculum_version_id)
        ))
        OR (v_row.o IS NULL AND v_row.su IS NULL AND v_row.t IS NULL)
      );

    v_row_kasasiz := GREATEST(v_row_total - v_row_kasali, 0);

    -- 2) İnceleme bekleyen staging adayları (STOK SAYILMAZ; 136:429-444 aynası)
    SELECT
      count(*)::integer,
      count(*) FILTER (WHERE s.staging_status = 'validating')::integer,
      count(*) FILTER (WHERE s.staging_status = 'needs_review')::integer
    INTO v_aday_total, v_aday_validating, v_aday_review
    FROM public.ai_question_staging s
    WHERE s.staging_status NOT IN ('rejected','promoted','already_promoted')
      AND (v_row.g IS NULL OR s.grade_level = v_row.g)
      AND (v_row.s IS NULL OR s.subject_id = v_row.s)
      AND (v_row.d IS NULL OR s.proposed_difficulty = v_row.d)
      AND (v_row.t IS NULL OR s.proposed_topic_id = v_row.t)
      AND (v_row.su IS NULL OR s.proposed_subtopic_id = v_row.su)
      AND (v_row.o IS NULL
           OR s.metadata ->> 'required_outcome_id' = v_row.o::text);

    -- 3) Satır hedefi: 1) kullanıcı açık hedefi; 2) kasa plan sürümü
    --    (vault_subtopic_targets; admin_uretim_baglam ile AYNI sürüm kuralı:
    --    published öncelikli, yoksa en yüksek draft) — üst karttaki alt konu
    --    hedefi dağılım satırına da aynı kaynaktan okunur; 3) yoksa 'unknown'.
    v_row_target := NULL;
    IF p_target_override IS NOT NULL AND p_target_override > 0 THEN
      v_row_target := p_target_override;
      v_row_target_basis := 'kullanıcı açık hedefi (p_target_override; satır bazında; kasa hedefi satıra katlanmadı/bölünmedi)';
    ELSE
      SELECT t.question_target INTO v_row_target
      FROM public.vault_plan_versions pv
      JOIN public.vault_subtopic_targets t ON t.version_id = pv.id
      WHERE pv.vault_id = p_vault_id
        AND pv.status IN ('published','draft')
        AND t.subtopic_id = COALESCE(v_row.su,
              (SELECT o.subtopic_id FROM public.curriculum_outcomes o WHERE o.id = v_row.o))
      ORDER BY (pv.status = 'published') DESC, pv.version_no DESC
      LIMIT 1;
      IF v_row_target IS NOT NULL THEN
        v_row_target_basis := 'kasa plan sürümü hedefi (vault_subtopic_targets.question_target; published öncelikli, yoksa en yüksek draft — admin_uretim_baglam ile aynı sürüm kuralı)';
      ELSE
        v_row_target_basis := 'unknown — satır alt konusu kasa plan sürümünde hedefsiz; hedef için p_target_override gerekli';
      END IF;
    END IF;

    IF v_row_target IS NOT NULL THEN
      v_row_shortage := GREATEST(v_row_target - v_row_kasali, 0);
      -- Kasasız uygun sorular (üyelik yazımıyla) kısmi açığı kabedebilir (estimated).
      v_row_coverable := LEAST(v_row_kasasiz, v_row_shortage);
      v_row_new_need := GREATEST(v_row_shortage - v_row_coverable, 0);
      IF v_row_new_need > 0 THEN
        v_row_recommended := ceil(v_row_new_need::numeric / v_batch::numeric)::integer * v_batch;
      ELSE
        v_row_recommended := 0;
      END IF;
    ELSE
      v_row_shortage := NULL;
      v_row_coverable := NULL;
      v_row_new_need := NULL;
      v_row_recommended := NULL;
    END IF;

    v_row_mapping_basis := CASE
      WHEN v_row.o IS NOT NULL
        THEN 'question_outcome_mappings (review_status=''approved''); sürüm filtresi curriculum_outcomes üzerinden'
      WHEN v_row.su IS NOT NULL
        THEN 'question_curriculum_mappings.subtopic_id (review_status=''approved'')'
      WHEN v_row.t IS NOT NULL
        THEN 'question_curriculum_mappings.topic_id (review_status=''approved'')'
      ELSE 'kapsam eşleme filtresi yok — sınıf+ders(+zorluk) genel sayım'
    END;

    v_row_note := CASE
      WHEN v_row.o IS NOT NULL AND (v_row.su IS NOT NULL OR v_row.t IS NOT NULL)
        THEN 'Kazanım seçili: satır sayımı kazanım eşlemesiyle yapıldı; konu/alt konu yalnız etiket (öncelik: kazanım > alt konu > konu).'
      ELSE NULL
    END;

    v_rows_out := v_rows_out || to_jsonb(jsonb_build_object(
      'row_index', v_row_index,
      'grade_level', v_row.g,
      'subject_id', v_row.s,
      'subject_name', (SELECT x.name FROM public.subjects x WHERE x.id = v_row.s),
      'topic_id', v_row.t,
      'topic_name', (SELECT x.name FROM public.topics x WHERE x.id = v_row.t),
      'subtopic_id', v_row.su,
      'subtopic_name', (SELECT x.name FROM public.subtopics x WHERE x.id = v_row.su),
      'outcome_id', v_row.o,
      'outcome_code', (SELECT x.outcome_code FROM public.curriculum_outcomes x WHERE x.id = v_row.o),
      'difficulty', v_row.d,
      'stock', jsonb_build_object(
        'eligible_stock_in_vault', v_row_kasali,
        'eligible_stock_without_vault', v_row_kasasiz,
        'eligible_scope_total', v_row_total,
        'count_basis', 'distinct_question_id',
        'membership_eligibility_scope', p_inventory_scope,
        'mapping_basis', v_row_mapping_basis
      ),
      'candidates', jsonb_build_object(
        'staging_candidates_total', v_aday_total,
        'staging_candidates_validating', v_aday_validating,
        'staging_candidates_needs_review', v_aday_review,
        'staging_status', 'known',
        'staging_not_stock_note', 'Staging adayları STOK SAYILMAZ; onaylanıp üyelik yazılırsa açığın o kadarı kapanır.'
      ),
      'need', jsonb_build_object(
        'row_target', v_row_target,
        'row_target_basis', v_row_target_basis,
        'shortage_count', v_row_shortage,
        'shortage_status', CASE WHEN v_row_target IS NOT NULL THEN 'known' ELSE 'unknown' END,
        'coverable_from_unvaulted_eligible', v_row_coverable,
        'coverable_basis', CASE WHEN v_row_target IS NOT NULL THEN 'estimated' ELSE 'unknown' END,
        'new_generation_need', v_row_new_need,
        'new_generation_need_status', CASE WHEN v_row_target IS NOT NULL THEN 'known' ELSE 'unknown' END,
        'recommended_generation_count', v_row_recommended,
        'recommended_generation_status', CASE WHEN v_row_target IS NOT NULL THEN 'known' ELSE 'unknown' END
      ),
      'note', v_row_note
    ));
  END LOOP;

  v_truncated := v_total_rows > v_row_index;

  -- ------------------------------------------------------------
  -- Küme toplamları (BİRLİK/DISTINCT — çakışan seçimlerde mükerrer
  -- sayım yok). Eşleme kademeleri Kartezyen satır ailesiyle uyumlu:
  -- kazanım ailesi açıkken konu/alt konu ailesi satırda zaten
  -- wildcard'a düşer; birlik kesişim kümesi mantığı korunur.
  -- ------------------------------------------------------------
  SELECT
    count(DISTINCT q.id)::integer AS count,
    count(DISTINCT q.id) FILTER (WHERE m.id IS NOT NULL)::integer AS kasali
  INTO v_set
  FROM public.questions q
  LEFT JOIN public.question_vault_memberships m
    ON m.question_id = q.id
   AND m.vault_id = p_vault_id
   AND m.membership_status = 'active'
   AND (
     (p_inventory_scope = 'practice' AND m.practice_eligible = true)
     OR (p_inventory_scope = 'competition' AND m.competition_eligible = true)
     OR (p_inventory_scope = 'one_v_one' AND m.one_v_one_eligible = true)
     OR (p_inventory_scope = 'exam' AND m.exam_eligible = true)
   )
  WHERE q.is_active = true
    AND q.approval_status = 'approved'
    AND (p_grades IS NULL OR q.grade_level = ANY(p_grades))
    AND (p_subject_ids IS NULL OR q.subject_id = ANY(p_subject_ids))
    AND (p_difficulties IS NULL OR q.difficulty = ANY(p_difficulties))
    AND (
      (p_outcome_ids IS NOT NULL AND cardinality(p_outcome_ids) > 0 AND EXISTS (
        SELECT 1
        FROM public.question_outcome_mappings qom
        JOIN public.curriculum_outcomes co ON co.id = qom.outcome_id
        WHERE qom.question_id = q.id
          AND qom.outcome_id = ANY(p_outcome_ids)
          AND qom.review_status = 'approved'
          AND (p_curriculum_version_id IS NULL
               OR co.curriculum_version_id = p_curriculum_version_id)
      ))
      OR (COALESCE(array_length(p_outcome_ids, 1), 0) = 0
          AND p_subtopic_ids IS NOT NULL AND cardinality(p_subtopic_ids) > 0 AND EXISTS (
        SELECT 1
        FROM public.question_curriculum_mappings qcm
        WHERE qcm.question_id = q.id
          AND qcm.subtopic_id = ANY(p_subtopic_ids)
          AND qcm.review_status = 'approved'
          AND (p_curriculum_version_id IS NULL
               OR qcm.curriculum_version_id = p_curriculum_version_id)
      ))
      OR (COALESCE(array_length(p_outcome_ids, 1), 0) = 0
          AND COALESCE(array_length(p_subtopic_ids, 1), 0) = 0
          AND p_topic_ids IS NOT NULL AND cardinality(p_topic_ids) > 0 AND EXISTS (
        SELECT 1
        FROM public.question_curriculum_mappings qcm
        WHERE qcm.question_id = q.id
          AND qcm.topic_id = ANY(p_topic_ids)
          AND qcm.review_status = 'approved'
          AND (p_curriculum_version_id IS NULL
               OR qcm.curriculum_version_id = p_curriculum_version_id)
      ))
      OR (COALESCE(array_length(p_outcome_ids, 1), 0) = 0
          AND COALESCE(array_length(p_subtopic_ids, 1), 0) = 0
          AND COALESCE(array_length(p_topic_ids, 1), 0) = 0)
    );

  -- Küme staging toplamı (birlik; satır ailesi kademeleriyle uyumlu)
  SELECT count(*)::integer
  INTO v_set_stg
  FROM public.ai_question_staging s
  WHERE s.staging_status NOT IN ('rejected','promoted','already_promoted')
    AND (p_grades IS NULL OR s.grade_level = ANY(p_grades))
    AND (p_subject_ids IS NULL OR s.subject_id = ANY(p_subject_ids))
    AND (p_difficulties IS NULL OR s.proposed_difficulty = ANY(p_difficulties))
    AND (
      (p_outcome_ids IS NOT NULL AND cardinality(p_outcome_ids) > 0
       AND s.metadata ->> 'required_outcome_id' = ANY(
             SELECT x::text FROM unnest(p_outcome_ids) AS x))
      OR (COALESCE(array_length(p_outcome_ids, 1), 0) = 0
          AND p_subtopic_ids IS NOT NULL AND cardinality(p_subtopic_ids) > 0
          AND s.proposed_subtopic_id = ANY(p_subtopic_ids))
      OR (COALESCE(array_length(p_outcome_ids, 1), 0) = 0
          AND COALESCE(array_length(p_subtopic_ids, 1), 0) = 0
          AND p_topic_ids IS NOT NULL AND cardinality(p_topic_ids) > 0
          AND s.proposed_topic_id = ANY(p_topic_ids))
      OR (COALESCE(array_length(p_outcome_ids, 1), 0) = 0
          AND COALESCE(array_length(p_subtopic_ids, 1), 0) = 0
          AND COALESCE(array_length(p_topic_ids, 1), 0) = 0)
    );

  -- Devam eden üretim işleri: kapsam bağlantısı şemada YOK → global
  -- sayı AYRI gösterilir (136:447-450 sözleşmesi korunur).
  SELECT count(*)::integer
  INTO v_jobs
  FROM public.ai_jobs j
  WHERE j.status IN ('pending','queued','processing');

  RETURN jsonb_build_object(
    'ok', true,
    'scope', jsonb_build_object(
      'vault_id', p_vault_id,
      'vault_code', v_vault.vault_code,
      'vault_name', v_vault.name,
      'curriculum_version_id', p_curriculum_version_id,
      'stock_scope', p_stock_scope,
      'inventory_scope', p_inventory_scope,
      'week_from', p_week_from,
      'week_to', COALESCE(p_week_to, p_week_from),
      'grades', p_grades,
      'subject_ids', p_subject_ids,
      'topic_ids', p_topic_ids,
      'subtopic_ids', p_subtopic_ids,
      'outcome_ids', p_outcome_ids,
      'difficulties', p_difficulties,
      'target_override_input', p_target_override,
      'active_student_count', p_active_student_count,
      'selection_note', 'Kasa kullanıcı seçimidir; çoklu kasa seçimi bu dilimde DESTEKLENMEZ (tek talep = tek kasa).'
    ),
    'policy', jsonb_build_object(
      'source', v_policy_source,
      'weekly_questions_per_student', v_weekly_questions,
      'target_repeat_weeks', v_repeat_weeks,
      'safety_factor', v_safety,
      'user_diversity_weight', v_diversity_weight,
      'minimum_inventory_floor', v_floor,
      'generation_batch_size', v_batch,
      'current_content_ratio', v_current_ratio,
      'review_content_ratio', v_review_ratio
    ),
    'vault_target', jsonb_build_object(
      'base_student_inventory', v_base,
      'diversity_multiplier', v_diversity,
      'dynamic_target', v_dynamic,
      'defined_vault_target', v_defined_target,
      'is_active_in_week_band', v_is_active,
      'activation_target_count', v_activation_target,
      'minimum_inventory_floor', v_floor,
      'target_override_applied', v_override_applied,
      'final_target_inventory', v_final,
      'actual_eligible_inventory', v_actual,
      'membership_shortage', v_shortage,
      'excess_count', v_excess,
      'current_content_target', v_current_target,
      'review_content_target', v_review_target,
      'recommended_generation_count', v_generation,
      'recommended_current_generation', v_gen_current,
      'recommended_review_generation', v_gen_review,
      'target_folding_note', 'Kasa hedefi tek kez burada gösterilir; alt kapsam satırlarına ÇARPILMADI/BÖLÜNMEDİ (dağıtım kuralı şemada yok).',
      'stock_floor_note', CASE
        WHEN p_stock_scope = 'weekly_competition'
        THEN '300 alt sınırı bu stok kapsamı planlamasında geçerlidir (060:93-98).'
        ELSE 'Bu stok kapsamında taban zorunluluğu yoktur (060:20-21).'
      END,
      'consumption_cap_note', '500 tüketim tavanı (öğrenci/ders/hafta; 068) BU HESABA katılmaz ve tavan olarak kullanılamaz.',
      'week_multiplication_guard', 'Hafta bandı hedefle ÇARPILMAZ; pencere durumu yalnız activation_target''ı açıp kapatır; final MAX ile birleştirilir.'
    ),
    'rows', v_rows_out,
    'set_totals', jsonb_build_object(
      'distinct_eligible_scope_total', (v_set.kasali + GREATEST((v_set.count - v_set.kasali), 0)),
      'distinct_stock_in_vault', v_set.kasali,
      'distinct_stock_without_vault', GREATEST((v_set.count - v_set.kasali), 0),
      'count_basis', 'birlik (DISTINCT question_id; satırlar arası mükerrer sayım yok)',
      'staging_candidates_total', v_set_stg,
      'staging_status', 'known',
      'need_note', 'İhtiyaç (target/shortage) toplamı verilmez: kasa hedefi alt kapsama katlanmadığından satır bazlı değerler butunlukla ''rows'' içindedir.'
    ),
    'pending_ai_jobs', v_jobs,
    'pending_ai_jobs_scope_note', 'ai_jobs satırlarının kapsam (konu/hafta) bağı şemada yoktur; sayım geneldir.',
    'limits', jsonb_build_object(
      'row_limit', v_limit,
      'rows_returned', v_row_index,
      'total_row_count', v_total_rows,
      'truncated', v_truncated
    ),
    'calculation_details', jsonb_build_object(
      'formula_version', 'uretim-planlayici-rows-v1 (136 preview aynası + çoklu kapsam satırları)',
      'stock_scopes', 'weekly_competition/rewarded_competition/training; inventory_scopes: practice/competition/one_v_one/exam',
      'unit_note', '300 taban (weekly_competition), 500 tüketim tavanı, batch 20 ayrı birimlerdir; karıştırılmaz.'
    )
  );
END;
$function$;

-- ---- uretim_planlayici_save_plan (170 AYRIM ile yeniden tanım) ----
CREATE OR REPLACE FUNCTION public.uretim_planlayici_save_plan(p_vault_id uuid, p_stock_scope text DEFAULT 'weekly_competition'::text, p_inventory_scope text DEFAULT 'practice'::text, p_week_from integer DEFAULT 1, p_week_to integer DEFAULT 1, p_active_student_count integer DEFAULT 0, p_total_quantity integer DEFAULT NULL::integer, p_plan_rows jsonb DEFAULT NULL::jsonb, p_plan_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_vault record;
  v_policy record;
  v_actor uuid;
  v_limit_note text;
  v_open_request_id uuid;
  v_open_status text;
  v_open_current integer;
  v_open_review integer;
  v_open_count integer;
  v_snapshot_id uuid;
  v_demand jsonb;
  v_demand_priority text;
  v_request_id uuid;
  v_row_count integer;
  v_i integer;
  v_row jsonb;
  v_txt text;
  v_clean_rows jsonb := '[]'::jsonb;
  v_row_grade smallint;
  v_row_subject uuid;
  v_row_topic uuid;
  v_row_subtopic uuid;
  v_row_outcome uuid;
  v_row_difficulty text;
  v_row_selected integer;
  v_row_recommended integer;
  v_row_note text;
  v_sum_selected integer := 0;
  v_current integer;
  v_review integer;
  v_note text;
BEGIN
  -- Yetki (fail-closed): service_role VEYA planner izni.
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT (
       private.current_user_has_admin_permission('ai.manage')
       OR private.current_user_has_admin_permission('questions.approve')
     )
  THEN
    RAISE EXCEPTION 'Üretim planlayıcı için admin yetkisi gerekli.'
      USING ERRCODE = '42501';
  END IF;

  v_actor := auth.uid();

  IF p_vault_id IS NULL THEN
    RAISE EXCEPTION 'Kasa (vault) seçimi gerekli.' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_vault
  FROM public.question_vaults v
  WHERE v.id = p_vault_id AND v.is_active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Aktif kasa bulunamadı.' USING ERRCODE = 'P0001';
  END IF;

  IF p_stock_scope NOT IN ('weekly_competition','rewarded_competition','training') THEN
    RAISE EXCEPTION 'Geçersiz stok kapsamı.' USING ERRCODE = 'P0001';
  END IF;
  IF p_inventory_scope NOT IN ('practice','competition','one_v_one','exam') THEN
    RAISE EXCEPTION 'Geçersiz kasa/kullanım kapsamı.' USING ERRCODE = 'P0001';
  END IF;
  -- 170 AYRIM: kullanım bayrağı (allow_*) planlama/önizleme/kayıtta ARANMAZ;
  -- öğrenciye açılma ayrı activation/yerleşim adımının kapısıdır.

  IF p_week_from IS NULL OR p_week_from < 0 OR p_week_from > 52 THEN
    RAISE EXCEPTION 'Geçersiz hafta aralığı.' USING ERRCODE = 'P0001';
  END IF;
  IF COALESCE(p_week_to, p_week_from) < p_week_from
     OR COALESCE(p_week_to, p_week_from) > p_week_from + 52 THEN
    RAISE EXCEPTION 'Geçersiz hafta aralığı.' USING ERRCODE = 'P0001';
  END IF;

  IF p_active_student_count IS NULL OR p_active_student_count < 0 THEN
    RAISE EXCEPTION 'Geçersiz aktif öğrenci sayısı.' USING ERRCODE = 'P0001';
  END IF;

  IF p_total_quantity IS NULL OR p_total_quantity < 1 OR p_total_quantity > 2000 THEN
    RAISE EXCEPTION 'Toplam miktar 1-2000 arasında olmalı.'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_plan_rows IS NULL OR jsonb_typeof(p_plan_rows) <> 'array'
     OR jsonb_array_length(p_plan_rows) = 0 THEN
    RAISE EXCEPTION 'Dağılım satırları (p_plan_rows) boş olamaz.'
      USING ERRCODE = 'P0001';
  END IF;

  v_row_count := jsonb_array_length(p_plan_rows);
  IF v_row_count > 200 THEN
    RAISE EXCEPTION 'Dağılım satır sayısı en fazla 200 olabilir.'
      USING ERRCODE = 'P0001';
  END IF;

  -- Policy: mevcut zincirin ensure yardımcısı (varsayılan policy yoksa açar).
  PERFORM public.ensure_question_vault_demand_policy(p_vault_id);

  SELECT * INTO v_policy
  FROM public.question_vault_demand_policies p
  WHERE p.vault_id = p_vault_id AND p.is_active = true
  ORDER BY p.created_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Talep politika kaydı oluşturulamadı.'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_inventory_scope <> v_policy.inventory_scope THEN
    RAISE EXCEPTION 'Kasa politika kapsamı (%) ile seçilen kullanım kapsamı (%) uyuşmuyor.',
                    v_policy.inventory_scope, p_inventory_scope
      USING ERRCODE = 'P0001';
  END IF;

  v_i := 0;
  WHILE v_i < v_row_count LOOP
    v_row := p_plan_rows -> v_i;
    IF v_row IS NULL OR jsonb_typeof(v_row) <> 'object' THEN
      RAISE EXCEPTION 'Satır %: geçersiz satır.', v_i + 1 USING ERRCODE = 'P0001';
    END IF;

    -- sınıf (zorunlu)
    IF NOT (v_row ? 'grade_level')
       OR NOT (v_row ->> 'grade_level') ~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'Satır %: geçerli sınıf gerekli.', v_i + 1 USING ERRCODE = 'P0001';
    END IF;
    v_row_grade := (v_row ->> 'grade_level')::smallint;
    IF v_row_grade < 1 OR v_row_grade > 12 THEN
      RAISE EXCEPTION 'Satır %: sınıf 1-12 arasında olmalı.', v_i + 1 USING ERRCODE = 'P0001';
    END IF;

    -- ders (zorunlu)
    v_txt := NULLIF(btrim(COALESCE(v_row ->> 'subject_id', '')), '');
    IF v_txt IS NULL
       OR v_txt !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' THEN
      RAISE EXCEPTION 'Satır %: geçerli ders kimliği gerekli.', v_i + 1 USING ERRCODE = 'P0001';
    END IF;
    v_row_subject := v_txt::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.subjects x WHERE x.id = v_row_subject) THEN
      RAISE EXCEPTION 'Satır %: ders bulunamadı.', v_i + 1 USING ERRCODE = 'P0001';
    END IF;

    -- konu (opsiyonel)
    v_row_topic := NULL;
    v_txt := NULLIF(btrim(COALESCE(v_row ->> 'topic_id', '')), '');
    IF v_txt IS NOT NULL THEN
      IF v_txt !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' THEN
        RAISE EXCEPTION 'Satır %: geçersiz konu kimliği.', v_i + 1 USING ERRCODE = 'P0001';
      END IF;
      v_row_topic := v_txt::uuid;
      IF NOT EXISTS (SELECT 1 FROM public.topics x WHERE x.id = v_row_topic) THEN
        RAISE EXCEPTION 'Satır %: konu bulunamadı.', v_i + 1 USING ERRCODE = 'P0001';
      END IF;
    END IF;

    -- alt konu (opsiyonel)
    v_row_subtopic := NULL;
    v_txt := NULLIF(btrim(COALESCE(v_row ->> 'subtopic_id', '')), '');
    IF v_txt IS NOT NULL THEN
      IF v_txt !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' THEN
        RAISE EXCEPTION 'Satır %: geçersiz alt konu kimliği.', v_i + 1 USING ERRCODE = 'P0001';
      END IF;
      v_row_subtopic := v_txt::uuid;
      IF NOT EXISTS (SELECT 1 FROM public.subtopics x WHERE x.id = v_row_subtopic) THEN
        RAISE EXCEPTION 'Satır %: alt konu bulunamadı.', v_i + 1 USING ERRCODE = 'P0001';
      END IF;
    END IF;

    -- kazanım (opsiyonel)
    v_row_outcome := NULL;
    v_txt := NULLIF(btrim(COALESCE(v_row ->> 'outcome_id', '')), '');
    IF v_txt IS NOT NULL THEN
      IF v_txt !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' THEN
        RAISE EXCEPTION 'Satır %: geçersiz kazanım kimliği.', v_i + 1 USING ERRCODE = 'P0001';
      END IF;
      v_row_outcome := v_txt::uuid;
      IF NOT EXISTS (SELECT 1 FROM public.curriculum_outcomes x WHERE x.id = v_row_outcome) THEN
        RAISE EXCEPTION 'Satır %: kazanım bulunamadı.', v_i + 1 USING ERRCODE = 'P0001';
      END IF;
    END IF;

    -- zorluk (opsiyonel)
    v_row_difficulty := NULLIF(btrim(COALESCE(v_row ->> 'difficulty', '')), '');
    IF v_row_difficulty IS NOT NULL
       AND v_row_difficulty NOT IN ('easy','medium','hard','mixed') THEN
      RAISE EXCEPTION 'Satır %: geçersiz zorluk.', v_i + 1 USING ERRCODE = 'P0001';
    END IF;

    -- seçilen (zorunlu)
    IF NOT (v_row ? 'selected')
       OR NOT (v_row ->> 'selected') ~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'Satır %: geçerli seçilen miktar gerekli.', v_i + 1 USING ERRCODE = 'P0001';
    END IF;
    v_row_selected := (v_row ->> 'selected')::integer;
    IF v_row_selected < 0 OR v_row_selected > 2000 THEN
      RAISE EXCEPTION 'Satır %: seçilen miktar 0-2000 arasında olmalı.', v_i + 1 USING ERRCODE = 'P0001';
    END IF;

    -- önerilen (opsiyonel, bilgilendirme amaçlı; zorlama yok)
    v_row_recommended := NULL;
    v_txt := NULLIF(btrim(COALESCE(v_row ->> 'recommended', '')), '');
    IF v_txt IS NOT NULL THEN
      IF v_txt !~ '^[0-9]+$' THEN
        RAISE EXCEPTION 'Satır %: geçersiz önerilen miktar.', v_i + 1 USING ERRCODE = 'P0001';
      END IF;
      v_row_recommended := v_txt::integer;
    END IF;

    v_row_note := NULLIF(btrim(COALESCE(v_row ->> 'note', '')), '');

    v_sum_selected := v_sum_selected + v_row_selected;

    v_clean_rows := v_clean_rows || jsonb_build_object(
      'grade_level', v_row_grade,
      'subject_id', v_row_subject,
      'topic_id', v_row_topic,
      'subtopic_id', v_row_subtopic,
      'outcome_id', v_row_outcome,
      'difficulty', v_row_difficulty,
      'recommended', v_row_recommended,
      'selected', v_row_selected,
      'note', v_row_note
    );

    v_i := v_i + 1;
  END LOOP;

  IF v_sum_selected <> p_total_quantity THEN
    RAISE EXCEPTION 'Dağılım satırlarının seçilen toplamı (%) toplam miktarla (%) uyuşmuyor.',
                    v_sum_selected, p_total_quantity
      USING ERRCODE = 'P0001';
  END IF;

  v_note := NULLIF(btrim(COALESCE(p_plan_note, '')), '');

  -- ------------------------------------------------------------
  -- Açık talep kontrolü (create_question_generation_request davranış
  -- aynası; 057:1174-1193): açık talep varsa YENİ TALEP AÇILMAZ,
  -- mevcut id döner (UI'ya 'created:false').
  -- ------------------------------------------------------------
  SELECT r.id, r.request_status, r.requested_question_count,
         r.current_question_count, r.review_question_count
  INTO v_open_request_id, v_open_status, v_open_count,
       v_open_current, v_open_review
  FROM public.question_generation_requests r
  WHERE r.vault_id = p_vault_id
    AND r.request_status IN (
      'pending_approval','approved','generating','reviewing',
      'awaiting_human_approval','placing'
    )
  ORDER BY r.created_at DESC
  LIMIT 1;

  IF v_open_request_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', true,
      'created', false,
      'request_id', v_open_request_id,
      'request_status', v_open_status,
      'requested_question_count', v_open_count,
      'current_question_count', v_open_current,
      'review_question_count', v_open_review,
      'snapshot_id', NULL,
      'plan_row_count', v_row_count,
      'plan_selected_total', v_sum_selected,
      'message', 'Bu kasa için açık bir üretim talebi zaten var; yeni talep açılmadı.'
    );
  END IF;

  -- ------------------------------------------------------------
  -- Mevcut zincir: snapshot (YAZAR) → pending_approval talep.
  -- ------------------------------------------------------------
  v_demand := public.calculate_question_vault_demand(
    p_vault_id, p_week_from, p_active_student_count, NULL
  );
  v_snapshot_id := (v_demand ->> 'snapshot_id')::uuid;

  v_current := ceil(
    p_total_quantity::numeric * v_policy.current_content_ratio
  )::integer;
  v_review := GREATEST(p_total_quantity - v_current, 0);

  IF (v_demand ->> 'recommended_generation_count')::integer > 0 THEN
    v_request_id := public.create_question_generation_request(v_snapshot_id);

    -- Kullanıcı toplamı + dağılım satırları: VAR OLAN vault_shortage
    -- anahtarları korunarak merge (counts tutarlı güncellenir).
    UPDATE public.question_generation_requests
    SET requested_question_count = p_total_quantity,
        current_question_count = v_current,
        review_question_count = v_review,
        generation_batch_size = v_policy.generation_batch_size,
        requested_by = v_actor,
        ai_generation_spec = jsonb_set(
                               jsonb_set(
                                 COALESCE(ai_generation_spec, '{}'::jsonb),
                                 '{current_question_count}', to_jsonb(v_current)),
                               '{review_question_count}', to_jsonb(v_review))
                             || jsonb_build_object(
                                  'plan_source', 'uretim_planlayici',
                                  'plan_total_quantity', p_total_quantity,
                                  'plan_rows', v_clean_rows,
                                  'plan_note', v_note,
                                  'plan_scope', jsonb_build_object(
                                    'stock_scope', p_stock_scope,
                                    'inventory_scope', p_inventory_scope,
                                    'week_from', p_week_from,
                                    'week_to', COALESCE(p_week_to, p_week_from),
                                    'active_student_count', p_active_student_count)),
        request_reason = COALESCE(request_reason, '{}'::jsonb)
                         || jsonb_build_object(
                              'planner_stock_scope', p_stock_scope,
                              'planner_week_from', p_week_from,
                              'planner_week_to', COALESCE(p_week_to, p_week_from),
                              'planner_plan_note', v_note),
        updated_at = now()
    WHERE id = v_request_id
      AND request_status = 'pending_approval';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Talep güncellenemedi (durum ara değişmiş olabilir).'
        USING ERRCODE = 'P0001';
    END IF;
  ELSE
    -- ------------------------------------------------------------
    -- Formula önerisi 0 (shortage yok): kullanıcı kararıyla plan
    -- yine pending_approval olarak açılır (kaba zorlama yok).
    -- Tekil-kasa açık talep unique indexi
    -- (idx_question_generation_requests_one_open_per_vault)
    -- mükerrerliği kesin engeller; unique_violation → mevcut id döner.
    -- ------------------------------------------------------------
    v_demand_priority := CASE
      WHEN v_demand ->> 'generation_priority' = 'critical' THEN 'critical'
      WHEN v_demand ->> 'generation_priority' = 'high' THEN 'high'
      WHEN v_demand ->> 'generation_priority' = 'low' THEN 'low'
      ELSE 'normal'
    END;

    BEGIN
      INSERT INTO public.question_generation_requests (
        vault_id, demand_snapshot_id, request_status,
        requested_question_count, current_question_count, review_question_count,
        generation_batch_size, generation_priority, request_reason,
        ai_generation_spec, requested_by
      ) VALUES (
        p_vault_id, v_snapshot_id, 'pending_approval',
        p_total_quantity, v_current, v_review,
        v_policy.generation_batch_size, v_demand_priority,
        jsonb_build_object(
          'shortage_count', (v_demand ->> 'shortage_count')::integer,
          'actual_inventory', (v_demand ->> 'actual_eligible_inventory')::integer,
          'target_inventory', (v_demand ->> 'final_target_inventory')::integer,
          'active_student_count', p_active_student_count,
          'planner_stock_scope', p_stock_scope,
          'planner_week_from', p_week_from,
          'planner_week_to', COALESCE(p_week_to, p_week_from),
          'planner_plan_note', v_note),
        jsonb_build_object(
          'generation_mode', 'vault_shortage',
          'current_question_count', v_current,
          'review_question_count', v_review,
          'use_reference_questions', true,
          'human_final_approval_required', true,
          'auto_vault_placement_after_approval', true,
          'plan_source', 'uretim_planlayici',
          'plan_total_quantity', p_total_quantity,
          'plan_rows', v_clean_rows,
          'plan_note', v_note,
          'plan_scope', jsonb_build_object(
            'stock_scope', p_stock_scope,
            'inventory_scope', p_inventory_scope,
            'week_from', p_week_from,
            'week_to', COALESCE(p_week_to, p_week_from),
            'active_student_count', p_active_student_count)),
        v_actor
      )
      RETURNING id INTO v_request_id;
    EXCEPTION WHEN unique_violation THEN
      SELECT r.id INTO v_request_id
      FROM public.question_generation_requests r
      WHERE r.vault_id = p_vault_id
        AND r.request_status IN (
          'pending_approval','approved','generating','reviewing',
          'awaiting_human_approval','placing'
        )
      ORDER BY r.created_at DESC
      LIMIT 1;
      RETURN jsonb_build_object(
        'ok', true,
        'created', false,
        'request_id', v_request_id,
        'request_status', 'pending_approval',
        'requested_question_count', NULL,
        'current_question_count', NULL,
        'review_question_count', NULL,
        'snapshot_id', v_snapshot_id,
        'plan_row_count', v_row_count,
        'plan_selected_total', v_sum_selected,
        'message', 'Bu kasa için açık bir üretim talebi zaten var; yeni talep açılmadı.'
      );
    END;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'created', true,
    'request_id', v_request_id,
    'request_status', 'pending_approval',
    'requested_question_count', p_total_quantity,
    'current_question_count', v_current,
    'review_question_count', v_review,
    'snapshot_id', v_snapshot_id,
    'plan_row_count', v_row_count,
    'plan_selected_total', v_sum_selected,
    'message', 'Plan pending_approval talebi olarak kaydedildi; üretim için ayrı insan onayı gerekir.'
  );
END;
$function$;

-- ------------------------------------------------------------
-- 1) Kasa üretim bağlamı (alt konu hedefi + açık talep + denetim adayı)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_uretim_baglam(
  p_vault_id uuid,
  p_subtopic_ids uuid[] DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_vault   record;
  v_version record;
  v_hedef   integer := 0;
  v_alt     jsonb := '[]'::jsonb;
  v_yerlesim bigint := 0;
  v_talepler jsonb := '[]'::jsonb;
  v_denetim  bigint := 0;
BEGIN
  -- Yetki kapısı — 169/141 birebir.
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT (
       private.current_user_has_admin_permission('ai.manage')
       OR private.current_user_has_admin_permission('questions.approve')
     )
  THEN
    RAISE EXCEPTION 'Kasa üretim bağlamı okuma için admin yetkisi gerekli.'
      USING ERRCODE = '42501';
  END IF;

  SELECT v.id, v.vault_code,
         NULLIF(btrim(COALESCE(v.metadata ->> 'target_question_count','')),'')::integer
           AS tanimli_hedef
    INTO v_vault
  FROM public.question_vaults v
  WHERE v.id = p_vault_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Kasa bulunamadı.' USING ERRCODE = 'P0001';
  END IF;

  SELECT pv.id, pv.version_no, pv.status
    INTO v_version
  FROM public.vault_plan_versions pv
  WHERE pv.vault_id = p_vault_id
    AND pv.status IN ('published','draft')
  ORDER BY (pv.status = 'published') DESC, pv.version_no DESC
  LIMIT 1;

  IF v_version.id IS NOT NULL THEN
    SELECT COALESCE(sum(t.question_target), 0)::integer INTO v_hedef
    FROM public.vault_subtopic_targets t
    WHERE t.version_id = v_version.id;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'alt_konu_id', t.subtopic_id,
             'ad', st.name,
             'hedef', t.question_target,
             'secili', TRUE) ORDER BY t.question_target DESC, st.name), '[]'::jsonb)
      INTO v_alt
    FROM public.vault_subtopic_targets t
    LEFT JOIN public.subtopics st ON st.id = t.subtopic_id
    WHERE t.version_id = v_version.id
      AND (p_subtopic_ids IS NULL OR t.subtopic_id = ANY (p_subtopic_ids));
  END IF;

  SELECT count(*) INTO v_yerlesim
  FROM public.weekly_vault_placements p
  WHERE p.vault_id = p_vault_id
    AND p.placement_status = 'active';

  -- Açık talepler (057 idx tek-açık-garantisi; dizi dürüstlük için).
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'talep_id', r.id,
           'durum', r.request_status,
           'adet', r.requested_question_count,
           'uretilen', r.generated_candidate_count,
           'plan_inceleme_payi', r.review_question_count,
           'bagli_aday', (SELECT count(*)::integer
                            FROM public.ai_question_staging s
                           WHERE s.metadata ->> 'generation_request_id' = r.id::text
                             AND s.staging_status NOT IN
                                 ('rejected','promoted','already_promoted')),
           'gorev_bekleyen', (SELECT count(*)::integer
                                FROM public.admin_bulk_gate_tasks g
                               WHERE g.status IN ('pending','claimed')
                                 AND g.staging_question_id IN (
                                       SELECT s2.id FROM public.ai_question_staging s2
                                        WHERE s2.metadata ->> 'generation_request_id' = r.id::text)),
           'gorev_toplam', (SELECT count(*)::integer
                              FROM public.admin_bulk_gate_tasks g
                             WHERE g.staging_question_id IN (
                                   SELECT s3.id FROM public.ai_question_staging s3
                                    WHERE s3.metadata ->> 'generation_request_id' = r.id::text)),
           'olustma', to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI')
         ) ORDER BY r.created_at DESC), '[]'::jsonb)
    INTO v_talepler
  FROM public.question_generation_requests r
  WHERE r.vault_id = p_vault_id
    AND r.request_status IN ('pending_approval','approved','generating','reviewing',
                             'awaiting_human_approval','placing');

  -- Denetimdeki adaylar: aynı alt konulara ait, reddedilmemiş/yükseltilmemiş
  -- staging satırları (talep-üstü bakış; tek-açık-kasası garantiyi bozmaz).
  SELECT count(*) INTO v_denetim
  FROM public.ai_question_staging s
  WHERE s.staging_status NOT IN ('rejected','promoted','already_promoted')
    AND (
      (p_subtopic_ids IS NOT NULL AND s.proposed_subtopic_id = ANY (p_subtopic_ids))
      OR (p_subtopic_ids IS NOT NULL AND s.metadata ->> 'required_outcome_id' IN (
            SELECT o.id::text FROM public.curriculum_outcomes o
            WHERE o.subtopic_id = ANY (p_subtopic_ids)))
      OR (s.metadata ->> 'generation_request_id' IN (
            SELECT q.id::text FROM public.question_generation_requests q
            WHERE q.vault_id = p_vault_id
              AND q.request_status IN ('pending_approval','approved','generating',
                                       'reviewing','awaiting_human_approval','placing')))
      OR (p_subtopic_ids IS NULL AND s.competition_generation_request_id IN (
            SELECT q.id FROM public.question_generation_requests q
            WHERE q.vault_id = p_vault_id
              AND q.request_status IN ('pending_approval','approved','generating',
                                       'reviewing','awaiting_human_approval','placing')))
    );

  RETURN jsonb_build_object(
    'kasa_kodu', v_vault.vault_code,
    'kasa_tanimli_hedef', v_vault.tanimli_hedef,
    'plan_surum', CASE
      WHEN v_version.id IS NULL THEN NULL
      WHEN v_version.status = 'published' THEN 'yayın v' || v_version.version_no
      ELSE 'taslak v' || v_version.version_no
    END,
    'kasa_plan_hedefi', v_hedef,
    'aktif_yerlesim', v_yerlesim,
    'plan_acigi', GREATEST(COALESCE(v_hedef,0) - v_yerlesim, 0),
    'alt_konu_hedefleri', v_alt,
    'acik_talepler', v_talepler,
    'denetimde_aday', v_denetim
  );
END;
$fn$;

-- ------------------------------------------------------------
-- 3a) CEO görevi bağlama (idempotent; ikinci görev açtırmaz)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_attach_ceo_task(
  p_request_id uuid,
  p_ceo_task_id text,
  p_state text DEFAULT 'queued'
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_req   record;
  v_actor uuid := auth.uid();
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT (
       private.current_user_has_admin_permission('ai.manage')
       OR private.current_user_has_admin_permission('questions.approve')
     )
  THEN
    RAISE EXCEPTION 'Admin permission required.';
  END IF;

  IF btrim(COALESCE(p_ceo_task_id, '')) = '' THEN
    RAISE EXCEPTION 'CEO görev kimliği boş olamaz.';
  END IF;

  SELECT r.id, r.request_status, r.metadata INTO v_req
  FROM public.question_generation_requests r
  WHERE r.id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Talep bulunamadı.';
  END IF;

  IF v_req.metadata ? 'ceo_task_id' THEN
    RETURN jsonb_build_object(
      'ok', true, 'attached', false,
      'ceo_task_id', v_req.metadata ->> 'ceo_task_id',
      'state', v_req.metadata ->> 'ceo_task_state',
      'message', 'CEO görevi zaten bağlı; ikinci görev açılmadı.'
    );
  END IF;

  IF v_req.request_status <> 'approved' THEN
    RAISE EXCEPTION 'Yalnız onaylanmış (approved) talebe CEO görevi bağlanır.';
  END IF;

  UPDATE public.question_generation_requests
     SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
           'ceo_task_id', btrim(p_ceo_task_id),
           'ceo_task_state', COALESCE(NULLIF(btrim(p_state),''),'queued'),
           'ceo_task_linked_at', to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
           'ceo_task_by', v_actor::text
         ),
         updated_at = now()
   WHERE id = p_request_id;

  RETURN jsonb_build_object('ok', true, 'attached', true,
    'ceo_task_id', btrim(p_ceo_task_id),
    'state', COALESCE(NULLIF(btrim(p_state),''),'queued'));
END;
$fn$;

-- ------------------------------------------------------------
-- 3b) CEO görev durumu güncelleme (gerçek durum + gerekçe)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_update_ceo_task_state(
  p_request_id uuid,
  p_state text,
  p_reason text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_meta jsonb;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT (
       private.current_user_has_admin_permission('ai.manage')
       OR private.current_user_has_admin_permission('questions.approve')
     )
  THEN
    RAISE EXCEPTION 'Admin permission required.';
  END IF;

  SELECT r.metadata INTO v_meta
  FROM public.question_generation_requests r
  WHERE r.id = p_request_id
  FOR UPDATE;

  IF v_meta IS NULL THEN
    RAISE EXCEPTION 'Talep bulunamadı.';
  END IF;

  -- Görev bağlı olmasa da durum/gerekçe yazılabilir: "CEO görevi açılamadı"
  -- gerçek durumu talep detayında görünür olmalı (operatör gereksinimi 3).
  UPDATE public.question_generation_requests
     SET metadata = COALESCE(metadata, '{}'::jsonb)
           - 'ceo_task_reason' - 'ceo_task_state_at'
           || jsonb_build_object(
                'ceo_task_state', btrim(p_state),
                'ceo_task_state_at', to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'))
           || CASE WHEN p_reason IS NULL THEN '{}'::jsonb
                   ELSE jsonb_build_object('ceo_task_reason', btrim(p_reason)) END,
         updated_at = now()
   WHERE id = p_request_id
  RETURNING metadata INTO v_meta;

  RETURN jsonb_build_object('ok', true,
    'ceo_task_id', v_meta -> 'ceo_task_id',
    'state', v_meta -> 'ceo_task_state',
    'reason', v_meta -> 'ceo_task_reason');
END;
$fn$;

-- ------------------------------------------------------------
-- 4) Aday (staging) → talep bağlama.
--    FK notu: ai_question_staging.competition_generation_request_id
--    competition_ai_generation_requests'a bağlıdır (yarışma fabrikası) ve
--    kasa-fabrika taleplerini (question_generation_requests) DOĞRU bağlamaz.
--    141'in kalıbı scope+metadata olduğu için bağ metadata'ya yazılır:
--    metadata.generation_request_id (yalnız boş bağlantılara).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_link_staging_to_request(
  p_request_id uuid,
  p_staging_ids uuid[]
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_n integer;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT (
       private.current_user_has_admin_permission('ai.manage')
       OR private.current_user_has_admin_permission('questions.approve')
     )
  THEN
    RAISE EXCEPTION 'Admin permission required.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.question_generation_requests WHERE id = p_request_id) THEN
    RAISE EXCEPTION 'Talep bulunamadı.';
  END IF;

  IF p_staging_ids IS NULL OR cardinality(p_staging_ids) = 0 THEN
    RETURN jsonb_build_object('ok', true, 'linked', 0);
  END IF;

  UPDATE public.ai_question_staging s
     SET metadata = COALESCE(s.metadata, '{}'::jsonb)
           || jsonb_build_object(
                'generation_request_id', p_request_id::text,
                'linked_at', to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'))
   WHERE s.id = ANY (p_staging_ids)
     AND NULLIF(btrim(COALESCE(s.metadata ->> 'generation_request_id', '')), '') IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  RETURN jsonb_build_object('ok', true, 'linked', v_n);
END;
$fn$;

-- ------------------------------------------------------------
-- 5) Talep detayı (teslim ekranı): aşama sayaçları + plan + CEO durumu
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_uretim_talep_detay(p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_r record;
  v_kasa text;
  v_plan jsonb := '[]'::jsonb;
  v_onaylayan text;
  v_gen bigint := 0;
  v_den bigint := 0;
  v_onay bigint := 0;
  v_yer bigint := 0;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT (
       private.current_user_has_admin_permission('ai.manage')
       OR private.current_user_has_admin_permission('questions.approve')
     )
  THEN
    RAISE EXCEPTION 'Admin permission required.';
  END IF;

  SELECT r.* INTO v_r FROM public.question_generation_requests r WHERE r.id = p_request_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Talep bulunamadı.' USING ERRCODE = 'P0001';
  END IF;

  SELECT v.vault_code INTO v_kasa
  FROM public.question_vaults v WHERE v.id = v_r.vault_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'konu_adi', tp.name,
           'alt_konu_adi', st.name,
           'alt_konu_id', (row ->> 'subtopic_id')::uuid,
           'zorluk', row ->> 'difficulty',
           'secilen', (row ->> 'selected')::integer
         ) ORDER BY ord), '[]'::jsonb)
    INTO v_plan
  FROM jsonb_array_elements(COALESCE(v_r.ai_generation_spec -> 'plan_rows', '[]'::jsonb))
         WITH ORDINALITY AS x(row, ord)
  LEFT JOIN public.topics tp ON tp.id = NULLIF(row ->> 'topic_id', '')::uuid
  LEFT JOIN public.subtopics st ON st.id = NULLIF(row ->> 'subtopic_id', '')::uuid;

  SELECT u.email INTO v_onaylayan
  FROM auth.users u WHERE u.id = v_r.approved_by;

  -- Canlı aşama sayaçları: 170 metadata bağı üzerinden (dış üretim hattında
  -- request kolonları boru hattı tarafından hiç güncellenmeyebilir; teslim
  -- ekranı GERÇEK bağlı aday sayısını göstermeli).
  SELECT
    count(*),
    count(*) FILTER (WHERE s.staging_status NOT IN ('rejected','promoted','already_promoted')),
    count(*) FILTER (WHERE s.staging_status IN ('approved','ready')),
    count(*) FILTER (WHERE w.id IS NOT NULL)
  INTO v_gen, v_den, v_onay, v_yer
  FROM public.ai_question_staging s
  LEFT JOIN public.weekly_vault_placements w
    ON w.question_id = s.final_question_id
   AND w.vault_id = v_r.vault_id
   AND w.placement_status = 'active'
  WHERE s.metadata ->> 'generation_request_id' = p_request_id::text;

  RETURN jsonb_build_object(
    'talep_id', v_r.id,
    'durum', v_r.request_status,
    'kasa_kodu', v_kasa,
    'istenen', v_r.requested_question_count,
    'uretilen', GREATEST(COALESCE(v_r.generated_candidate_count, 0), v_gen),
    'denetimdeki_aday', v_den,
    'plan_inceleme_payi', COALESCE(v_r.review_question_count, 0),
    'gorev_bekleyen', (SELECT count(*)::integer
                         FROM public.admin_bulk_gate_tasks g
                        WHERE g.status IN ('pending','claimed')
                          AND g.staging_question_id IN (
                                SELECT s4.id FROM public.ai_question_staging s4
                                 WHERE s4.metadata ->> 'generation_request_id' = p_request_id::text)),
    'gorev_toplam', (SELECT count(*)::integer
                       FROM public.admin_bulk_gate_tasks g
                      WHERE g.staging_question_id IN (
                            SELECT s5.id FROM public.ai_question_staging s5
                             WHERE s5.metadata ->> 'generation_request_id' = p_request_id::text)),
    'onaylanan', GREATEST(COALESCE(v_r.approved_question_count, 0), v_onay),
    'reddedilen', v_r.rejected_question_count,
    'kasaya_yerlesen', GREATEST(COALESCE(v_r.placed_question_count, 0), v_yer),
    'mevcut_uyelik', v_r.current_question_count,
    'ureatici_turu', v_r.producer_type,
    'dagitim_modu', v_r.dispatch_mode,
    'gorevli_ogretmen', NULLIF(btrim(COALESCE(v_r.producer_config ->> 'teacher_name', '')), ''),
    'producer_config', v_r.producer_config,
    'onaylayan', v_onaylayan,
    'onay_zamani', to_char(v_r.approved_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI'),
    'ceo_task_id', v_r.metadata ->> 'ceo_task_id',
    'ceo_task_state', v_r.metadata ->> 'ceo_task_state',
    'ceo_task_reason', v_r.metadata ->> 'ceo_task_reason',
    'ceo_task_linked_at', v_r.metadata ->> 'ceo_task_linked_at',
    'plan_rows', v_plan,
    'plan_notu', v_r.ai_generation_spec ->> 'plan_note',
    'olustma', to_char(v_r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI')
  );
END;
$fn$;

-- Erişim kalıbı 169 ile birebir.
REVOKE ALL ON FUNCTION public.admin_uretim_baglam(uuid, uuid[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_uretim_talep_detay(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_attach_ceo_task(uuid, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_update_ceo_task_state(uuid, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_link_staging_to_request(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_uretim_baglam(uuid, uuid[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_uretim_talep_detay(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_attach_ceo_task(uuid, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_update_ceo_task_state(uuid, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_link_staging_to_request(uuid, uuid[]) TO authenticated, service_role;

COMMIT;
