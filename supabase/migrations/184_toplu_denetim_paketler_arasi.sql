-- ============================================================================
-- 184_toplu_denetim_paketler_arasi.sql
-- ============================================================================
-- Amaç — Aday Soru Paketleri ana ekranındaki "Paketler Arası Toplu Denetim"
--   görünümünün TEK salt-okunur veri kaynağı: ders + (birden çok) sınıf +
--   isteğe bağlı konu filtresiyle TÜM paketlerdeki eşleşen adayları tek
--   sorguda listeler (sayfalı) ve grup sayılarını döndürür.
--
-- Mevcut işlevler yeniden kullanılır (yeni grup mantığı İCAT EDİLMEDİ):
--   * Grup kararının tek doğruluk kaynağı 133'teki
--     private.bulk_gate_classify(jsonb) fonksiyonudur. Bu RPC, tek paketlik
--     private.bulk_gate_candidate_rows'un topladığı ALANLARI (gates /
--     readiness / bulk sayaçları + staging_status) sınıf-tabanlı SQL ile
--     toplar ve her satırı BİREBİR aynı jsonb biçiminde classify'a verir.
--     classify hiçbir sorgu çalıştırmaz (IMMUTABLE); maliyet veri
--     toplamada değil kararda DEĞİLDİR — kapı tabloları yalnız denetlenmiş
--     adaylar için satır taşır.
--   * Hedef kasa gösterimi 178/181 çözümlemesinin salt-gösterim özetidir
--     (metadata.generation_request_id → talep.vault_id, yoksa doğrulanmış
--     metadata.target_vault_id). Nihai hedef/kapsam kararı YİNE 178
--     admin_candidate_vault_hedefi + 171 weekly_placement_gate'dedir; bu
--     RPC hiçbir kapıyı gevşetmez, hiçbir şey YAZMAZ.
--
-- Sayım sözleşmesi:
--   * grup_sayilari filtredeki TÜM eşleşmeler üzerindir (p_group'dan bağımsız).
--   * toplam, p_group filtresi UYGULANDIKTAN sonraki eşleşme sayısıdır.
--   * gecen_adet = ready_for_approval, karantina_adet = needs_fix.
--
-- Yetki: service_role ya da ai.manage / questions.approve (170/180 kalıbı).
--   anon/PUBLIC kapalı; yalnız authenticated çağırır.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.admin_toplu_denetim_adaylari(
  p_subject_id uuid,
  p_grades smallint[] DEFAULT NULL,
  p_topic_id uuid DEFAULT NULL,
  p_group text DEFAULT NULL,
  p_staging_ids uuid[] DEFAULT NULL,
  p_offset integer DEFAULT 0,
  p_limit integer DEFAULT 50
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_uid uuid;
  v_sonuc jsonb;
BEGIN
  -- Çağıran yetkisi (okuma; 170/180 kalıbı) ------------------------------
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

  IF p_subject_id IS NULL THEN
    RAISE EXCEPTION 'Ders filtresi zorunludur.' USING ERRCODE = '22023';
  END IF;

  -- Girdi sertleştirme (fail-closed sınırlar) ------------------------------
  p_offset := greatest(coalesce(p_offset, 0), 0);
  p_limit  := least(greatest(coalesce(p_limit, 50), 1), 200);
  IF p_group IS NOT NULL AND p_group NOT IN (
    'needs_fix', 'ready_for_approval', 'technical_error',
    'human_pending', 'waiting', 'running', 'closed'
  ) THEN
    p_group := NULL;
  END IF;

  SELECT sonuc INTO v_sonuc
  FROM (
  WITH aday AS (
    -- Filtredeki eşleşen adaylar (tüm paketler) ----------------------------
    SELECT
      s.id                                   AS staging_id,
      r.batch_id,
      r.candidate_index,
      coalesce(
        NULLIF(r.client_question_id, ''),
        NULLIF(s.metadata ->> 'client_question_id', '')
      )                                      AS aday_kodu,
      s.staging_status,
      s.grade_level,
      s.proposed_difficulty,
      t.name                                 AS konu_adi,
      st.name                                AS alt_konu_adi,
      b.producer_id,
      b.created_at                           AS batch_created_at,
      -- 178/181 gösterim özeti: talep soy hattı, yoksa doğrulanmış ZIP bağı.
      -- UUID dizesi REGEX ile doğrulanıp uuid'ye çevrilir (PK indeksi korunur;
      -- qgr.id::text karşılaştırması her satırda tam taramaya yol açardı).
      coalesce(
        (SELECT qgr.vault_id
           FROM public.question_generation_requests qgr
          WHERE qgr.id =
            CASE WHEN NULLIF(s.metadata ->> 'generation_request_id', '')
                      ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                 THEN NULLIF(s.metadata ->> 'generation_request_id', '')::uuid
            END
          LIMIT 1),
        CASE WHEN NULLIF(s.metadata ->> 'target_vault_id', '')
                  ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             THEN NULLIF(s.metadata ->> 'target_vault_id', '')::uuid
        END
      )                                      AS hedef_kasa_id
    FROM public.candidate_batch_candidate_results r
    JOIN public.ai_question_staging s ON s.id = r.staging_question_id
    JOIN public.candidate_question_batches b ON b.id = r.batch_id
    LEFT JOIN public.topics t    ON t.id  = s.proposed_topic_id
    LEFT JOIN public.subtopics st ON st.id = s.proposed_subtopic_id
    WHERE s.subject_id = p_subject_id
      AND (p_grades IS NULL OR s.grade_level = ANY (p_grades))
      AND (p_topic_id IS NULL OR s.proposed_topic_id = p_topic_id)
      AND (p_staging_ids IS NULL OR s.id = ANY (p_staging_ids))
  ),
  g_ans AS (
    SELECT DISTINCT ON (x.staging_question_id)
           x.staging_question_id, x.consensus_status AS durum
      FROM public.ai_answer_verification_runs x
     WHERE x.staging_question_id IN (SELECT staging_id FROM aday)
     ORDER BY x.staging_question_id,
              x.updated_at DESC NULLS LAST, x.created_at DESC
  ),
  g_cur AS (
    SELECT DISTINCT ON (x.staging_question_id)
           x.staging_question_id, x.status AS durum
      FROM public.ai_curriculum_fit_runs x
     WHERE x.staging_question_id IN (SELECT staging_id FROM aday)
     ORDER BY x.staging_question_id,
              x.updated_at DESC, x.created_at DESC
  ),
  g_qlt AS (
    SELECT DISTINCT ON (x.staging_question_id)
           x.staging_question_id, x.status AS durum
      FROM public.ai_question_quality_runs x
     WHERE x.staging_question_id IN (SELECT staging_id FROM aday)
     ORDER BY x.staging_question_id,
              x.updated_at DESC, x.created_at DESC
  ),
  g_stt AS (
    SELECT DISTINCT ON (x.staging_question_id)
           x.staging_question_id, x.status AS durum
      FROM public.ai_solve_time_verification_runs x
     WHERE x.staging_question_id IN (SELECT staging_id FROM aday)
     ORDER BY x.staging_question_id,
              x.updated_at DESC, x.created_at DESC
  ),
  g_org AS (
    SELECT DISTINCT ON (x.staging_question_id)
           x.staging_question_id, x.status AS durum
      FROM public.ai_originality_verification_runs x
     WHERE x.staging_question_id IN (SELECT staging_id FROM aday)
     ORDER BY x.staging_question_id,
              x.updated_at DESC, x.created_at DESC
  ),
  rd AS (
    SELECT DISTINCT ON (x.staging_question_id)
           x.staging_question_id,
           x.readiness_status AS durum,
           x.readiness_score  AS skor
      FROM public.ai_question_readiness_runs x
     WHERE x.staging_question_id IN (SELECT staging_id FROM aday)
     ORDER BY x.staging_question_id,
              x.evaluated_at DESC NULLS LAST, x.created_at DESC
  ),
  blk AS (
    -- 133'teki bulk sayaçlarının sınıf-tabanlı hâli (aday × paket) ----------
    SELECT t.staging_question_id,
           run.batch_id,
           jsonb_build_object(
             'pending', count(*) FILTER (WHERE t.status = 'pending'),
             'running', count(*) FILTER (WHERE t.status = 'running'),
             'failed',  count(*) FILTER (WHERE t.status = 'failed')
           ) AS sayilar
      FROM public.admin_bulk_gate_tasks t
      JOIN public.admin_bulk_gate_runs run ON run.id = t.bulk_run_id
     WHERE t.staging_question_id IN (SELECT staging_id FROM aday)
     GROUP BY t.staging_question_id, run.batch_id
  ),
  siniflandirilmis AS (
    -- Karar YALNIZ 133 classify'ta; jsonb alan adları bulk_gate_candidate_rows
    -- ile birebir aynıdır (gates.<kapi>.status, readiness.status/score, bulk).
    -- Ölçek kısayolu (eşdeğerlik 133 sırasıyla ispatlı): hiçbir kapı/readiness/
    -- bulk kaydı olmayan ve kararı kapanmamış aday classify'ta KAÇINILMAZ
    -- 'waiting'e düşer (4. adım tümüyle NULL'dan geçmez, 5. adım answer NULL →
    -- waiting). Bu alt küme için classify çağrılmaz; şüpheli her satır yine
    -- classify'a gider — karar mercii değişmez.
    SELECT a.*,
           jsonb_build_object(
             'answer',      ga.durum,
             'curriculum',  gc.durum,
             'quality',     gq.durum,
             'solve_time',  gs.durum,
             'originality', go.durum
           ) AS kapilar,
           rd.durum AS readiness_durumu,
           CASE
             WHEN ga.durum IS NULL AND gc.durum IS NULL AND gq.durum IS NULL
                  AND gs.durum IS NULL AND go.durum IS NULL AND rd.durum IS NULL
                  AND blk.staging_question_id IS NULL
                  AND a.staging_status NOT IN ('rejected', 'promoted')
             THEN 'waiting'
             ELSE private.bulk_gate_classify(jsonb_build_object(
               'staging_status', a.staging_status,
               'gates', jsonb_build_object(
                 'answer',      jsonb_build_object('status', ga.durum),
                 'curriculum',  jsonb_build_object('status', gc.durum),
                 'quality',     jsonb_build_object('status', gq.durum),
                 'solve_time',  jsonb_build_object('status', gs.durum),
                 'originality', jsonb_build_object('status', go.durum)
               ),
               'readiness', jsonb_build_object(
                 'status', rd.durum,
                 'score',  rd.skor
               ),
               'bulk', coalesce(blk.sayilar, '{}'::jsonb)
             ))
           END AS grup
      FROM aday a
      LEFT JOIN g_ans ga ON ga.staging_question_id = a.staging_id
      LEFT JOIN g_cur gc ON gc.staging_question_id = a.staging_id
      LEFT JOIN g_qlt gq ON gq.staging_question_id = a.staging_id
      LEFT JOIN g_stt gs ON gs.staging_question_id = a.staging_id
      LEFT JOIN g_org go ON go.staging_question_id = a.staging_id
      LEFT JOIN rd       ON rd.staging_question_id = a.staging_id
      LEFT JOIN blk      ON blk.staging_question_id = a.staging_id
                         AND blk.batch_id = a.batch_id
  ),
  filtreli AS (
    SELECT * FROM siniflandirilmis
     WHERE p_group IS NULL OR grup = p_group
  ),
  toplam AS (
    SELECT count(*) AS n FROM filtreli
  ),
  sayfali AS (
    -- soru_ozet YALNIZ sayfadaki satırlar için okunur (question_text TOAST
    -- yükü 19k+ satırda tam tarama maliyetine dönüşür).
    SELECT f.*,
           v.vault_code  AS kasa_kodu,
           v.week_number AS kasa_hafta,
           left(coalesce(s2.question_text, ''), 120) AS soru_ozet
      FROM filtreli f
      LEFT JOIN public.question_vaults v ON v.id = f.hedef_kasa_id
      LEFT JOIN public.ai_question_staging s2 ON s2.id = f.staging_id
     ORDER BY CASE f.grup
                WHEN 'needs_fix'           THEN 1
                WHEN 'ready_for_approval'  THEN 2
                WHEN 'technical_error'     THEN 3
                WHEN 'human_pending'       THEN 4
                WHEN 'waiting'             THEN 5
                WHEN 'running'             THEN 6
                ELSE 7
              END,
              f.batch_created_at DESC,
              f.candidate_index
     LIMIT p_limit OFFSET p_offset
  )
  SELECT jsonb_build_object(
    'toplam', (SELECT n FROM toplam),
    'grup_sayilari', coalesce(
      (SELECT jsonb_object_agg(g.grup, g.n)
         FROM (SELECT s.grup, count(*) AS n
                 FROM siniflandirilmis s GROUP BY s.grup) g),
      '{}'::jsonb),
    'sayfa', jsonb_build_object(
      'offset', p_offset,
      'limit',  p_limit
    ),
    'gecen_adet', coalesce((SELECT count(*) FROM siniflandirilmis
                             WHERE grup = 'ready_for_approval'), 0),
    'karantina_adet', coalesce((SELECT count(*) FROM siniflandirilmis
                                 WHERE grup = 'needs_fix'), 0),
    'satirlar', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'staging_id', f.staging_id,
               'batch_id', f.batch_id,
               'paket', f.producer_id,
               'paket_kisa', left(f.batch_id::text, 8),
               'aday_kodu', f.aday_kodu,
               'sinif', f.grade_level,
               'zorluk', f.proposed_difficulty,
               'konu', f.konu_adi,
               'alt_konu', f.alt_konu_adi,
               'grup', f.grup,
               'staging_durumu', f.staging_status,
               'kapilar', f.kapilar,
               'readiness_durumu', f.readiness_durumu,
               'soru_ozet', f.soru_ozet,
               'kasa_kodu', f.kasa_kodu,
               'kasa_hafta', f.kasa_hafta
             ) ORDER BY
               CASE f.grup
                 WHEN 'needs_fix'          THEN 1
                 WHEN 'ready_for_approval' THEN 2
                 WHEN 'technical_error'    THEN 3
                 WHEN 'human_pending'      THEN 4
                 WHEN 'waiting'            THEN 5
                 WHEN 'running'            THEN 6
                 ELSE 7
               END,
               f.batch_created_at DESC,
               f.candidate_index)
        FROM sayfali f
    ), '[]'::jsonb)
  ) AS sonuc
  ) q;

  RETURN v_sonuc;
END;
$fn$;

REVOKE ALL ON FUNCTION public.admin_toplu_denetim_adaylari(
  uuid, smallint[], uuid, text, uuid[], integer, integer
) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.admin_toplu_denetim_adaylari(
  uuid, smallint[], uuid, text, uuid[], integer, integer
) TO authenticated, service_role;
