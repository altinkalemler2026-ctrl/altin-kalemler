-- ============================================================
-- 172 — Üretim talimatı bağlamı okuma RPC'si (yalnız salt okuma)
--
-- Amaç: talep detayındaki "Üretim talimatı ve boş şablon" indirmesinin
-- sınıf/ders/hafta/kasa/kazanım/zorluk/adet alanlarını RLS altındaki
-- doğrudan SELECT yerine SECURITY DEFINER kapıdan okunur kılmak
-- (question_generation_requests / question_vaults'ta authenticated
-- SELECT yetkisi YOKTUR — 170 deseni bilinçlidir, GRANT EKLENMEZ).
--
-- Yetki kapısı admin_uretim_talep_detay ile birebirdir: service_role veya
-- ai.manage / questions.approve. Yayın/üretim kararı yoktur.
-- Kazanım kodu: satır outcome_id'si önceliklidir; yoksa alt konuya bağlı
-- TEK aktif kazanım kullanılır, birden fazlaysa uydurma yapılmaz (null →
-- talimat konu/alt konu adına düşer).
-- ============================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.admin_uretim_talimat_baglami(p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_r record;
  v_kasa record;
  v_rows jsonb := '[]'::jsonb;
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

  SELECT v.vault_code, v.name, v.grade_level, v.subject_id
    INTO v_kasa
  FROM public.question_vaults v WHERE v.id = v_r.vault_id;

  SELECT COALESCE(jsonb_agg(row_out ORDER BY ord), '[]'::jsonb) INTO v_rows
  FROM (
    SELECT
      ord,
      jsonb_build_object(
        'konu_adi', tp.name,
        'alt_konu_adi', st.name,
        'alt_konu_id', NULLIF(x.row ->> 'subtopic_id', '')::uuid,
        'grade_level', COALESCE((x.row ->> 'grade_level')::integer, v_kasa.grade_level),
        'subject_name', s.name,
        'zorluk', x.row ->> 'difficulty',
        'secilen', (x.row ->> 'selected')::integer,
        -- Kazanım çözümleme basamakları (uydurma yok):
        -- 1) plan satırı outcome_id  2) alt konuya bağlı TEK aktif kazanım
        -- 3) konuya bağlı TEK aktif kazanım  4) talebe bağlı TÜM adayların
        --    ortak required_outcome_id'si (aday kanıtı). Hiçbiri → null.
        'outcome_code', COALESCE(
          (SELECT o0.outcome_code FROM public.curriculum_outcomes o0
            WHERE o0.id = NULLIF(x.row ->> 'outcome_id', '')::uuid),
          (SELECT min(o1.outcome_code) FROM public.curriculum_outcomes o1
            WHERE o1.subtopic_id = NULLIF(x.row ->> 'subtopic_id', '')::uuid
              AND o1.is_active
            GROUP BY o1.subtopic_id
           HAVING count(*) = 1),
          (SELECT min(o2.outcome_code) FROM public.curriculum_outcomes o2
            WHERE o2.topic_id = NULLIF(x.row ->> 'topic_id', '')::uuid
              AND o2.subtopic_id IS NULL AND o2.is_active
            GROUP BY o2.topic_id
           HAVING count(*) = 1),
          (SELECT min(o3.outcome_code)
             FROM public.ai_question_staging s3
             JOIN public.curriculum_outcomes o3
               ON o3.id = NULLIF(s3.metadata ->> 'required_outcome_id', '')::uuid
            WHERE s3.metadata ->> 'generation_request_id' = p_request_id::text
            GROUP BY s3.metadata ->> 'required_outcome_id'
           HAVING count(DISTINCT s3.metadata ->> 'required_outcome_id') = 1)
        ),
        'outcome_kaynagi', CASE
          WHEN COALESCE(NULLIF(x.row ->> 'outcome_id', ''), '') <> ''
            THEN 'plan satırı'
          WHEN (SELECT count(*) FROM public.curriculum_outcomes o1
                 WHERE o1.subtopic_id = NULLIF(x.row ->> 'subtopic_id', '')::uuid
                   AND o1.is_active) = 1
            THEN 'alt konu tekil eşlemesi'
          WHEN (SELECT count(*) FROM public.curriculum_outcomes o2
                 WHERE o2.topic_id = NULLIF(x.row ->> 'topic_id', '')::uuid
                   AND o2.subtopic_id IS NULL AND o2.is_active) = 1
            THEN 'konu tekil eşlemesi'
          WHEN (SELECT count(DISTINCT s3.metadata ->> 'required_outcome_id')
                  FROM public.ai_question_staging s3
                 WHERE s3.metadata ->> 'generation_request_id' = p_request_id::text
                   AND NULLIF(s3.metadata ->> 'required_outcome_id', '') IS NOT NULL) = 1
            THEN 'talebe bağlı aday kanıtı'
          ELSE NULL
        END
      ) AS row_out
    FROM jsonb_array_elements(
           COALESCE(v_r.ai_generation_spec -> 'plan_rows', '[]'::jsonb)
         ) WITH ORDINALITY AS x(row, ord)
    LEFT JOIN public.topics tp ON tp.id = NULLIF(x.row ->> 'topic_id', '')::uuid
    LEFT JOIN public.subtopics st ON st.id = NULLIF(x.row ->> 'subtopic_id', '')::uuid
    LEFT JOIN public.subjects s
      ON s.id = COALESCE(NULLIF(x.row ->> 'subject_id', '')::uuid, v_kasa.subject_id)
  ) q;

  RETURN jsonb_build_object(
    'talep_id', v_r.id,
    'kasa_kodu', v_kasa.vault_code,
    'kasa_adi', v_kasa.name,
    'grade_level', COALESCE(v_kasa.grade_level,
      (v_r.ai_generation_spec -> 'plan_rows' -> 0 ->> 'grade_level')::integer),
    'subject_name', (SELECT s.name FROM public.subjects s
                      WHERE s.id = COALESCE(
                        (v_r.ai_generation_spec -> 'plan_rows' -> 0 ->> 'subject_id')::uuid,
                        v_kasa.subject_id)),
    'week_from', COALESCE((v_r.request_reason ->> 'planner_week_from')::integer, 0),
    'week_to', COALESCE((v_r.request_reason ->> 'planner_week_to')::integer,
                        (v_r.request_reason ->> 'planner_week_from')::integer, 0),
    'stock_scope', COALESCE(v_r.request_reason ->> 'planner_stock_scope', 'weekly_competition'),
    'inventory_scope', COALESCE(v_r.request_reason ->> 'planner_inventory_scope', ''),
    'istenen', v_r.requested_question_count,
    'plan_notu', v_r.ai_generation_spec ->> 'plan_note',
    'rows', v_rows
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.admin_uretim_talimat_baglami(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_uretim_talimat_baglami(uuid) TO authenticated, service_role;

COMMIT;
