-- 178 — Aday → haftalık kasa hedef çözümlemesi (SALT OKUNUR).
--
-- Amaç: onay ekranında operatöre "neyi hangi kasaya onayladığını" göstermek ve
-- yerleşimi talep soy hattı üzerinden (staging.metadata.generation_request_id →
-- request.vault_id → vault) ÇÖZÜLEBİLİR kılmak. 171 yazıcı RPC'lerini
-- (weekly_placement_gate / place_question_in_weekly_vault) VE 040 yayın
-- kapılarını hiçbir şekilde baypas etmez; yalnız durum + gerekçe üretir.
--
-- Alt konu (171 kapısının zorunlu girdisi): 171'in kendi çözümleyicisi
-- question_outcome_mappings'i okur; promote akışı ise yalnız
-- question_curriculum_mappings yazar → gerçek adaylarda alt konu çözümsüz
-- kalır (kopuk adım). Bu fonksiyon alt konuyu sırayla çözer:
--   1) staging.proposed_subtopic_id
--   2) metadata.outcome_code → curriculum_outcomes.subtopic_id
--   3) metadata.outcome_code → topic → haftalık haritada TEK alt konu
--   4) onaylı sorunun question_curriculum_mappings.topic_id → tek alt konu
-- Çözülemezse alt_konu_belirsiz=true döner; panel operatöre konu altındaki
-- alt konuları seçenek olarak sunar (place RPC'sine açık p_subtopic_id geçer).
--
-- Durumlar:
--   engelli        → hedef çözülemedi / kapsam uyuşmuyor / başka kasada aktif
--   onay_bekliyor  → nihai onay yok (soru henüz oluşmadı ya da onaylı değil)
--   soru_pasif     → soru onaylı ama yayınlanmadı (040 activate gerekli)
--   yerlesebilir   → yerleşim ön koşulları tam (nihai kapı yine weekly_placement_gate)
--   zaten_yerlesik → bu kasada aktif üyelik + yerleşim var (izlenebilir kimlikler)
CREATE OR REPLACE FUNCTION public.admin_candidate_vault_hedefi(p_staging_question_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid;
  v_st record;
  v_req_id uuid;
  v_req_durum text;
  v_req_vault uuid;
  v_v  record;
  v_q_onay text;
  v_q_aktif boolean;
  v_soru_id uuid;
  v_soru_kodu text;
  v_m_id uuid;
  v_m_durum text;
  v_wp_id uuid;
  v_wp_durum text;
  v_other_vault uuid;
  v_topic uuid;
  v_subtopic uuid;
  v_subtopic_ad text;
  v_secenekler jsonb;
  v_sebepler jsonb := '[]'::jsonb;
  v_durum text;
  v_ders text;
BEGIN
  -- Çağıran yetkisi (okuma; 170 kalıbı) --------------------------------
  v_uid := auth.uid();
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    IF v_uid IS NULL THEN
      RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
    END IF;
    IF NOT (
         private.current_user_has_admin_permission('ai.manage')
      OR private.current_user_has_admin_permission('questions.approve')
    ) THEN
      RAISE EXCEPTION 'Admin permission required.' USING ERRCODE = '42501';
    END IF;
  END IF;

  SELECT
    s.id,
    s.metadata ->> 'generation_request_id' AS req_id,
    s.metadata ->> 'outcome_code'          AS outcome_code,
    s.grade_level, s.subject_id, s.proposed_difficulty,
    s.proposed_question_code, s.final_question_id, s.staging_status,
    s.proposed_topic_id, s.proposed_subtopic_id
  INTO v_st
  FROM public.ai_question_staging s
  WHERE s.id = p_staging_question_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('durum', 'engelli',
      'sebep_kodu', 'aday_bulunamadi',
      'sebep', 'Aday kaydı bulunamadı.',
      'sebep_listesi', '["Aday kaydı bulunamadı."]'::jsonb,
      'staging_id', p_staging_question_id);
  END IF;

  SELECT s.name INTO v_ders FROM public.subjects s WHERE s.id = v_st.subject_id;

  IF v_st.req_id IS NULL OR v_st.req_id !~* '^[0-9a-f-]{36}$' THEN
    RETURN jsonb_build_object('durum', 'engelli',
      'sebep_kodu', 'talep_baglantisi_eksik',
      'sebep', 'Aday bir üretim talebiyle bağlantılı değil (metadata.generation_request_id yok).',
      'sebep_listesi', '["Aday bir üretim talebiyle bağlantılı değil; hedef kasa talep soy hattından çözülemez."]'::jsonb,
      'staging_id', v_st.id,
      'aday_kodu', v_st.proposed_question_code,
      'sinif', v_st.grade_level, 'ders', v_ders,
      'kazanım', v_st.outcome_code, 'zorluk', v_st.proposed_difficulty);
  END IF;

  SELECT r.id, r.request_status, r.vault_id INTO v_req_id, v_req_durum, v_req_vault
  FROM public.question_generation_requests r
  WHERE r.id = v_st.req_id::uuid;

  IF v_req_id IS NULL OR v_req_vault IS NULL THEN
    RETURN jsonb_build_object('durum', 'engelli',
      'sebep_kodu', 'kasa_cozulemedi',
      'sebep', 'Bağlı üretim talebi veya talebin hedef kasası bulunamadı.',
      'sebep_listesi', '["Bağlı üretim talebi veya talebin hedef kasası bulunamadı."]'::jsonb,
      'staging_id', v_st.id, 'talep_id', v_req_id);
  END IF;

  SELECT v.id, v.vault_code, v.vault_type, v.is_active, v.week_number,
         v.grade_level, v.subject_id, v.difficulty_level
  INTO v_v
  FROM public.question_vaults v
  WHERE v.id = v_req_vault;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('durum', 'engelli',
      'sebep_kodu', 'kasa_cozulemedi',
      'sebep', 'Talebin hedef kasası kayıtlı değil.',
      'sebep_listesi', '["Talebin hedef kasası kayıtlı değil."]'::jsonb,
      'staging_id', v_st.id, 'talep_id', v_req_id);
  END IF;

  -- Kapsam karşılaştırması (aday ↔ hedef kasa) ---------------------------
  IF v_st.grade_level IS DISTINCT FROM v_v.grade_level THEN
    v_sebepler := v_sebepler || jsonb_build_array(
      format('Sınıf uyuşmuyor: aday %s. sınıf, kasa %s. sınıf.',
             v_st.grade_level, v_v.grade_level));
  END IF;
  IF v_st.subject_id IS DISTINCT FROM v_v.subject_id THEN
    v_sebepler := v_sebepler || jsonb_build_array(
      'Ders uyuşmuyor: aday ile hedef kasa farklı derse ait.');
  END IF;
  IF v_v.difficulty_level IS NOT NULL
     AND v_st.proposed_difficulty IS NOT NULL
     AND v_st.proposed_difficulty <> v_v.difficulty_level THEN
    v_sebepler := v_sebepler || jsonb_build_array(
      format('Zorluk uyuşmuyor: aday "%s", kasa "%s".',
             v_st.proposed_difficulty, v_v.difficulty_level));
  END IF;
  IF v_v.vault_type <> 'weekly' THEN
    v_sebepler := v_sebepler || jsonb_build_array(
      format('%s haftalık (weekly) bir kasa değil (%s); haftalık aktarım kapalı.',
             v_v.vault_code, v_v.vault_type));
  END IF;
  IF v_v.is_active IS DISTINCT FROM true THEN
    v_sebepler := v_sebepler || jsonb_build_array(
      format('%s kasası pasif; haftalık aktarım kapalı.', v_v.vault_code));
  END IF;
  IF jsonb_array_length(v_sebepler) > 0 THEN
    RETURN jsonb_build_object('durum', 'engelli',
      'sebep_kodu', 'kapsam_uyumsuz',
      'sebep_listesi', v_sebepler,
      'staging_id', v_st.id,
      'aday_kodu', v_st.proposed_question_code,
      'talep_id', v_req_id, 'talep_durumu', v_req_durum,
      'sinif', v_st.grade_level, 'ders', v_ders,
      'kazanım', v_st.outcome_code, 'zorluk', v_st.proposed_difficulty,
      'kasa_id', v_v.id, 'kasa_kodu', v_v.vault_code, 'kasa_hafta', v_v.week_number);
  END IF;

  -- Alt konu çözümü (171 kapısı açık p_subtopic_id kabul eder) -----------
  v_topic := v_st.proposed_topic_id;
  IF v_topic IS NULL AND v_st.outcome_code IS NOT NULL THEN
    SELECT o.topic_id INTO v_topic
    FROM public.curriculum_outcomes o
    WHERE o.outcome_code = v_st.outcome_code
      AND o.subject_id = v_st.subject_id
    LIMIT 1;
  END IF;

  v_subtopic := coalesce(
    v_st.proposed_subtopic_id,
    CASE WHEN v_st.outcome_code IS NOT NULL THEN
      (SELECT o.subtopic_id FROM public.curriculum_outcomes o
        WHERE o.outcome_code = v_st.outcome_code
          AND o.subject_id = v_st.subject_id
          AND o.subtopic_id IS NOT NULL
        LIMIT 1)
    END,
    CASE WHEN v_st.outcome_code IS NOT NULL THEN
      (SELECT CASE WHEN count(DISTINCT m.subtopic_id) = 1
                   THEN min(m.subtopic_id::text)::uuid END
         FROM public.curriculum_outcomes o
         JOIN public.curriculum_subtopic_week_map m
           ON m.topic_id = o.topic_id
          AND m.academic_year = '2026-2027'
          AND m.grade_level = v_st.grade_level
          AND m.subject_id = v_st.subject_id
        WHERE o.outcome_code = v_st.outcome_code
          AND o.subject_id = v_st.subject_id)
    END,
    CASE WHEN v_st.final_question_id IS NOT NULL THEN
      (SELECT CASE WHEN count(DISTINCT m2.subtopic_id) = 1
                   THEN min(m2.subtopic_id::text)::uuid END
         FROM public.question_curriculum_mappings qcm
         JOIN public.curriculum_subtopic_week_map m2
           ON m2.topic_id = qcm.topic_id
          AND m2.academic_year = '2026-2027'
          AND m2.grade_level = v_st.grade_level
          AND m2.subject_id = v_st.subject_id
        WHERE qcm.question_id = v_st.final_question_id)
    END
  );

  IF v_subtopic IS NOT NULL THEN
    SELECT s.name INTO v_subtopic_ad FROM public.subtopics s WHERE s.id = v_subtopic;
  END IF;

  -- Operatör seçeneği: konu altındaki alt konular (ilk işleme haftasıyla).
  IF v_topic IS NOT NULL THEN
    SELECT jsonb_agg(
             jsonb_build_object('id', s.id, 'ad', s.name, 'ilk_hafta', w.min_week)
             ORDER BY coalesce(w.min_week, 999), s.name
           )
      INTO v_secenekler
      FROM public.subtopics s
      LEFT JOIN (
        SELECT m.subtopic_id, min(m.first_instruction_week) AS min_week
          FROM public.curriculum_subtopic_week_map m
         WHERE m.academic_year = '2026-2027'
           AND m.grade_level = v_st.grade_level
           AND m.subject_id = v_st.subject_id
         GROUP BY m.subtopic_id
      ) w ON w.subtopic_id = s.id
     WHERE s.topic_id = v_topic
       AND s.is_active;
  END IF;

  -- Soru / üyelik izi -----------------------------------------------------
  IF v_st.final_question_id IS NOT NULL THEN
    SELECT q.approval_status, q.is_active, q.id, q.question_code
      INTO v_q_onay, v_q_aktif, v_soru_id, v_soru_kodu
    FROM public.questions q WHERE q.id = v_st.final_question_id;

    SELECT m.id, m.membership_status INTO v_m_id, v_m_durum
    FROM public.question_vault_memberships m
    WHERE m.vault_id = v_v.id AND m.question_id = v_st.final_question_id;

    SELECT wp.id, wp.placement_status INTO v_wp_id, v_wp_durum
    FROM public.weekly_vault_placements wp
    WHERE wp.vault_id = v_v.id AND wp.question_id = v_st.final_question_id;

    SELECT m2.vault_id INTO v_other_vault
    FROM public.question_vault_memberships m2
    WHERE m2.question_id = v_st.final_question_id
      AND m2.membership_status = 'active'
      AND m2.vault_id <> v_v.id
    LIMIT 1;
  END IF;

  v_durum := CASE
    WHEN v_st.final_question_id IS NULL THEN 'onay_bekliyor'
    WHEN v_q_onay IS DISTINCT FROM 'approved' THEN 'onay_bekliyor'
    WHEN v_other_vault IS NOT NULL THEN 'engelli'
    WHEN v_m_durum = 'active' AND v_wp_durum = 'active' THEN 'zaten_yerlesik'
    WHEN v_q_aktif IS DISTINCT FROM true THEN 'soru_pasif'
    ELSE 'yerlesebilir'
  END CASE;

  RETURN jsonb_build_object(
    'durum', v_durum,
    'sebep_kodu', CASE
      WHEN v_durum = 'engelli' AND v_other_vault IS NOT NULL
        THEN 'baska_kasada_aktif'
      WHEN v_durum = 'engelli' THEN 'genel'
      ELSE NULL END,
    'sebep_listesi', CASE
      WHEN v_durum = 'engelli' AND v_other_vault IS NOT NULL
        THEN jsonb_build_array(format(
          'Soru başka bir kasada aktif üyelik taşıyor (%s); 151 tek-kasa kuralı.',
          v_other_vault))
      ELSE '[]'::jsonb END,
    'staging_id', v_st.id,
    'aday_kodu', v_st.proposed_question_code,
    'talep_id', v_req_id, 'talep_durumu', v_req_durum,
    'sinif', v_st.grade_level, 'ders', v_ders,
    'kazanım', v_st.outcome_code, 'zorluk', v_st.proposed_difficulty,
    'kasa_id', v_v.id, 'kasa_kodu', v_v.vault_code, 'kasa_hafta', v_v.week_number,
    'alt_konu_id', v_subtopic,
    'alt_konu_adi', v_subtopic_ad,
    'alt_konu_belirsiz', (v_subtopic IS NULL AND v_topic IS NOT NULL),
    'alt_konu_secenekleri', coalesce(v_secenekler, '[]'::jsonb),
    'soru_id', v_soru_id, 'soru_kodu', v_soru_kodu,
    'soru_onayli', (v_q_onay = 'approved'),
    'soru_aktif', v_q_aktif,
    'umyelik_id', v_m_id, 'umyelik_durumu', v_m_durum,
    'yerlesim_id', v_wp_id, 'yerlesim_durumu', v_wp_durum,
    'staging_durumu', v_st.staging_status);
END;
$function$;
