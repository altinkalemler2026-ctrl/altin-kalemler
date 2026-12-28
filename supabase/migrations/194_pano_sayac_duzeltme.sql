-- ============================================================
-- 194 — TOPLU DENETİM PANELİ SAYAÇ DÜZELTMESİ (KULLANICI KARARI 2026-12-16)
--
-- Şikâyet: "Kuyruğa ekleme tamamlandığında denetim tamamlandı gösterilmemeli."
-- Kök neden: admin_toplu_denetim_pano_ozeti içinde
--   * denetlenen_aday  → HERHANGİ bir kapı koşumu satırı varsa sayıyordu
--     (bu satırlar kuyruğa alma anında tüm adaylar için oluşur → 6.088).
--   * devam_ediyor_aday→ pending/running GÖREVİ olan her adayı sayıyordu
--     (kuyrukta bekleyenler de pending görev taşır → 6.088).
--   * aktif_isler      → eski admin_toplu_denetim_isleri'ni okuyordu (boş) →
--     çalışırken "Aktif iş yok".
--
-- YENİ SAYAÇ TANIMLARI (11 kural) — Toplam = Sırada + Denetimde + Denetlenen;
-- Geçen/Karantina/İnsan/Teknik, Denetlenen'in AYRI alt kırılımlarıdır:
--   1 Toplam            : filtredeki benzersiz gerçek aday (QA hariç, kural 11).
--   2 Sırada bekleyen   : kuyruğa alınmış, HENÜZ hiçbir kontrolü başlamamış.
--   3 Denetimde         : kontrolü başlamış ama nihai değerlendirme bitmemiş.
--   4 Denetlenen        : GEREKLİ BÜTÜN otomatik kapılar sonuçlanmış
--                         (bulk_gate_classify terminal kararı; tek kapı yetmez).
--   5 Geçen             : nihai operatör onayına hazır (ready_for_approval).
--   6 Otomatik düzeltilerek geçen : düzeltme/otomatik-düzeltme sonrası geçen.
--   7 Karantina / İnsan / Teknik : needs_fix / human_pending / technical_error.
--   8 Aktif iş          : GERÇEK admin_bulk_gate_tasks + worker sağlık tabloları.
--   9 Filtre tutarlılığı: tüm sayaçlar TEK filtre üzerinden (184 ile aynı).
--  10 İlerleme          : gerçek tamamlanma %, kalan soru, son tamamlanma, ETA.
--  11 QA test adayları hariç (p_include_test=false iken).
--
-- Yetkili karar kaynağı DEĞİŞMEZ: private.bulk_gate_classify (133/184). Bu
-- fonksiyon yalnız sayaç TOPLAMINI doğru tanımlar; kabul/ret ÜRETMEZ.
-- ============================================================
BEGIN;

CREATE OR REPLACE FUNCTION public.admin_toplu_denetim_pano_ozeti(
  p_subject_id uuid,
  p_grades smallint[] DEFAULT NULL::smallint[],
  p_topic_id uuid DEFAULT NULL::uuid,
  p_topic_ids uuid[] DEFAULT NULL::uuid[],
  p_subtopic_id uuid DEFAULT NULL::uuid,
  p_difficulty text DEFAULT NULL::text,
  p_target_vault_id uuid DEFAULT NULL::uuid,
  p_include_test boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO ''
SET statement_timeout TO '30s'
AS $fn$
DECLARE
  v_uid uuid;
  v_184 jsonb;
  v_toplam int := 0;
  v_waiting int := 0;
  v_running int := 0;
  v_teknik int := 0;
  v_sirada int := 0;
  v_denetimde int := 0;
  v_denetlenen int := 0;
  v_kalan int := 0;
  v_otomatik int := 0;
  v_duzeltme_gonderen int := 0;
  v_kasaya int := 0;
  v_gorev_toplam int := 0;
  v_gorev_bitti int := 0;
  v_gorev_acik int := 0;
  v_gorev_hata int := 0;
  v_gorev_atlanan int := 0;
  v_run_id uuid;
  v_run_created timestamptz;
  v_pct numeric := 0;
  v_son_at timestamptz;
  v_done60 numeric := 0;
  v_eta bigint := 0;
  v_durum text;
BEGIN
  v_uid := auth.uid();
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    IF v_uid IS NULL OR NOT (
         private.current_user_has_admin_permission('ai.manage')
      OR private.current_user_has_admin_permission('questions.approve')
    ) THEN
      RAISE EXCEPTION 'Admin permission required.' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Yetkili grup sınıflandırması (bulk_gate_classify) — aynı filtre. (kural 9)
  v_184 := public.admin_toplu_denetim_adaylari(
    p_subject_id, p_grades, p_topic_id, NULL, NULL, 0, 1,
    p_topic_ids, p_subtopic_id, p_difficulty, p_target_vault_id,
    p_include_test);

  v_toplam   := coalesce(nullif(v_184 ->> 'toplam', '')::int, 0);
  v_waiting  := coalesce((v_184 -> 'grup_sayilari' ->> 'waiting')::int, 0);
  v_running  := coalesce((v_184 -> 'grup_sayilari' ->> 'running')::int, 0);
  v_teknik   := coalesce((v_184 -> 'grup_sayilari' ->> 'technical_error')::int, 0);

  -- Kural 4 (KULLANICI 2026-12-17): Denetlenen YALNIZ akademik değerlendirmesi
  -- tamamlanan adaylar = terminal akademik kararlar (needs_fix + ready_for_approval
  -- + human_pending + closed). TEKNİK HATA akademik başarısızlık DEĞİLDİR, bu
  -- yüzden Denetlenen'e DAHİL EDİLMEZ; ayrı sayaçtır (kural 7). Bölünme:
  --   Toplam = Sırada + Denetimde + Teknik hata + Denetlenen.
  v_denetlenen := greatest(v_toplam - v_waiting - v_running - v_teknik, 0);
  v_kalan      := greatest(v_toplam - v_denetlenen, 0);   -- = waiting + running + teknik

  -- Tek filtre (184 ile AYNI predicate) — kural 2/3 bölünmesi, kural 6/7 ek,
  -- kural 10 zaman/hız ölçümleri. (kural 9, 11)
  WITH filtre AS (
    SELECT DISTINCT s.id AS staging_id, s.final_question_id
      FROM public.candidate_batch_candidate_results r
      JOIN public.ai_question_staging s ON s.id = r.staging_question_id
      JOIN public.candidate_question_batches b ON b.id = r.batch_id
     WHERE s.subject_id = p_subject_id
       AND (p_grades IS NULL OR s.grade_level = ANY (p_grades))
       AND (p_topic_ids IS NULL OR s.proposed_topic_id = ANY (p_topic_ids))
       AND (p_topic_id IS NULL OR s.proposed_topic_id = p_topic_id)
       AND (p_subtopic_id IS NULL OR s.proposed_subtopic_id = p_subtopic_id)
       AND (p_difficulty IS NULL OR s.proposed_difficulty = p_difficulty)
       AND (p_include_test OR (b.metadata ->> 'qa_fixture') IS DISTINCT FROM 'true')
       AND (p_target_vault_id IS NULL OR coalesce(
             (SELECT qgrv.vault_id FROM public.question_generation_requests qgrv
               WHERE qgrv.id = CASE WHEN NULLIF(s.metadata ->> 'generation_request_id', '')
                         ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                        THEN NULLIF(s.metadata ->> 'generation_request_id', '')::uuid END
               LIMIT 1),
             CASE WHEN NULLIF(s.metadata ->> 'target_vault_id', '')
                       ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  THEN NULLIF(s.metadata ->> 'target_vault_id', '')::uuid END
           ) = p_target_vault_id)
  ),
  ga AS (SELECT DISTINCT ON (x.staging_question_id) x.staging_question_id sid,
                x.consensus_status st, x.updated_at up
           FROM public.ai_answer_verification_runs x
          WHERE x.staging_question_id IN (SELECT staging_id FROM filtre)
          ORDER BY x.staging_question_id, x.updated_at DESC NULLS LAST, x.created_at DESC),
  gc AS (SELECT DISTINCT ON (x.staging_question_id) x.staging_question_id sid,
                x.status st, x.updated_at up
           FROM public.ai_curriculum_fit_runs x
          WHERE x.staging_question_id IN (SELECT staging_id FROM filtre)
          ORDER BY x.staging_question_id, x.updated_at DESC NULLS LAST, x.created_at DESC),
  gq AS (SELECT DISTINCT ON (x.staging_question_id) x.staging_question_id sid,
                x.status st, x.updated_at up
           FROM public.ai_question_quality_runs x
          WHERE x.staging_question_id IN (SELECT staging_id FROM filtre)
          ORDER BY x.staging_question_id, x.updated_at DESC NULLS LAST, x.created_at DESC),
  tsk AS (SELECT t.staging_question_id sid,
                 bool_or(t.status = 'running')   AS any_running,
                 bool_or(t.status IN ('pending','running')) AS any_open
            FROM public.admin_bulk_gate_tasks t
           WHERE t.staging_question_id IN (SELECT staging_id FROM filtre)
           GROUP BY t.staging_question_id),
  corr AS (SELECT c.staging_question_id sid,
                  bool_or(c.status = 'accepted') AS ok,
                  bool_or(c.status IN ('recorded','dispatched')) AS sent
             FROM public.candidate_correction_requests c
            WHERE c.staging_question_id IN (SELECT staging_id FROM filtre)
            GROUP BY c.staging_question_id),
  autofx AS (SELECT sid FROM (
               SELECT staging_question_id sid FROM public.ai_answer_verification_runs
                WHERE metadata ? 'otomatik_duzeltme'
               UNION
               SELECT staging_question_id sid FROM public.ai_question_quality_runs
                WHERE metadata ? 'otomatik_duzeltme') u
             WHERE sid IN (SELECT staging_id FROM filtre)),
  cal AS (
    SELECT f.staging_id, f.final_question_id,
           ga.st a_st, ga.up a_up, gc.st c_st, gc.up c_up, gq.st q_st, gq.up q_up,
           (ga.sid IS NOT NULL) a_req, (gc.sid IS NOT NULL) c_req, (gq.sid IS NOT NULL) q_req,
           coalesce(tsk.any_running, false) a_run,
           (tsk.sid IS NOT NULL) has_task,
           coalesce(corr.ok, false)   corr_ok,
           coalesce(corr.sent, false) corr_sent,
           (autofx.sid IS NOT NULL)   autofx,
           EXISTS (SELECT 1 FROM public.weekly_vault_placements wp
                    WHERE wp.question_id = f.final_question_id
                      AND wp.placement_status = 'active'
                      AND f.final_question_id IS NOT NULL) kasa
      FROM filtre f
      LEFT JOIN ga ON ga.sid = f.staging_id
      LEFT JOIN gc ON gc.sid = f.staging_id
      LEFT JOIN gq ON gq.sid = f.staging_id
      LEFT JOIN tsk ON tsk.sid = f.staging_id
      LEFT JOIN corr ON corr.sid = f.staging_id
      LEFT JOIN autofx ON autofx.sid = f.staging_id),
  -- "denetim sonucu (otomatik kapılar) tamamlandı" bayrağı (kural 10 ölçümü)
  bitmis AS (
    SELECT (a_st IS NOT NULL AND c_st IS NOT NULL AND q_st IS NOT NULL
            AND a_st NOT IN ('waiting_solver_1','waiting_solver_2')
            AND c_st NOT IN ('waiting_reviewer_1','waiting_reviewer_2')
            AND q_st NOT IN ('waiting_reviewer_1','waiting_reviewer_2')) tamam,
           greatest(a_up, c_up, q_up) tamam_at
      FROM cal)
  SELECT
    -- kural 2: kuyrukta (kapı koşumu ya da görevi var) AMA henüz başlamamış
    count(*) FILTER (WHERE (a_req OR c_req OR q_req OR has_task)
      AND NOT ( a_run
                OR (a_st IS NOT NULL AND a_st <> 'waiting_solver_1')
                OR (c_st IS NOT NULL AND c_st <> 'waiting_reviewer_1')
                OR (q_st IS NOT NULL AND q_st <> 'waiting_reviewer_1'))),
    -- kural 6: düzeltme/otomatik-düzeltme sonrası geçen
    count(*) FILTER (WHERE corr_ok OR autofx),
    -- ek: düzeltmeye gönderilen / kasaya yerleşen
    count(*) FILTER (WHERE corr_sent),
    count(*) FILTER (WHERE kasa)
    INTO v_sirada, v_otomatik, v_duzeltme_gonderen, v_kasaya
  FROM cal;

  -- kural 3: başladı ama henüz nihai değil = (waiting + running) − sırada
  v_denetimde := greatest(v_waiting + v_running - v_sirada, 0);

  -- kural 8 + 10: GERÇEK görev tablosundan ilerleme, son tamamlanma, hız ve ETA.
  WITH filtre AS (
    SELECT DISTINCT s.id AS staging_id
      FROM public.candidate_batch_candidate_results r
      JOIN public.ai_question_staging s ON s.id = r.staging_question_id
      JOIN public.candidate_question_batches b ON b.id = r.batch_id
     WHERE s.subject_id = p_subject_id
       AND (p_grades IS NULL OR s.grade_level = ANY (p_grades))
       AND (p_topic_ids IS NULL OR s.proposed_topic_id = ANY (p_topic_ids))
       AND (p_topic_id IS NULL OR s.proposed_topic_id = p_topic_id)
       AND (p_subtopic_id IS NULL OR s.proposed_subtopic_id = p_subtopic_id)
       AND (p_difficulty IS NULL OR s.proposed_difficulty = p_difficulty)
       AND (p_include_test OR (b.metadata ->> 'qa_fixture') IS DISTINCT FROM 'true')
  )
  SELECT count(*),
         count(*) FILTER (WHERE t.status = 'completed'),
         count(*) FILTER (WHERE t.status IN ('pending','running')),
         count(*) FILTER (WHERE t.status = 'failed'),
         count(*) FILTER (WHERE t.status = 'skipped'),
         (array_agg(t.bulk_run_id ORDER BY (t.status = 'running') DESC NULLS LAST,
                                            t.completed_at DESC NULLS LAST)
            FILTER (WHERE t.bulk_run_id IS NOT NULL))[1],
         min(t.created_at),
         max(t.completed_at) FILTER (WHERE t.status = 'completed'),
         count(*) FILTER (WHERE t.status = 'completed'
                                AND t.completed_at > now() - interval '60 minutes')
    INTO v_gorev_toplam, v_gorev_bitti, v_gorev_acik, v_gorev_hata, v_gorev_atlanan,
         v_run_id, v_run_created, v_son_at, v_done60
  FROM public.admin_bulk_gate_tasks t
  WHERE t.staging_question_id IN (SELECT staging_id FROM filtre);

  -- kural 10: gerçek tamamlanma yüzdesi (aday düzeyi) + ETA (görev hızından).
  IF v_toplam > 0 THEN
    v_pct := round(100.0 * v_denetlenen / v_toplam, 1);
  END IF;
  IF v_done60 > 0 AND v_gorev_acik > 0 THEN
    v_eta := round(v_gorev_acik::numeric / v_done60 * 3600)::bigint;
  ELSE
    v_eta := 0;
  END IF;

  -- kural 8: aktif iş kartını GERÇEK worker/görev verisinden üret.
  IF v_running > 0 THEN
    v_durum := 'calisiyor';
  ELSIF v_gorev_acik > 0 THEN
    v_durum := 'sirada';
  ELSIF v_gorev_toplam > 0 THEN
    v_durum := 'tamamlandi';
  ELSE
    v_durum := NULL;
  END IF;

  RETURN (v_184 -> 'grup_sayilari')
    || jsonb_build_object(
         'toplam', v_toplam,
         -- kural 2/3/4: bu üç alan panelin Sayaç satırını besler
         'waiting', v_sirada,
         'devam_ediyor_aday', v_denetimde,
         'denetlenen_aday', v_denetlenen,
         -- kural 6
         'otomatik_duzeltilerek_gecen', v_otomatik,
         -- ek alanlar (geriye dönük uyum)
         'duzeltmeye_gonderilen', v_duzeltme_gonderen,
         'kasaya_yerlesen', v_kasaya,
         'gorev_acilmis_aday', v_gorev_toplam,
         -- kural 10: gerçek ilerleme ölçümleri
         'tamamlanma_yuzdesi', v_pct,
         'kalan_aday', v_kalan,
         'son_tamamlanan_at', (CASE WHEN v_son_at IS NULL THEN NULL
                                    ELSE to_jsonb(v_son_at) END),
         'tahmini_kalan_sn', v_eta,
         -- kuyruklar (mevcut, çalışıyor)
         'kuyruklar', public.admin_toplu_denetim_kuyruklari(),
         -- kural 8: aktif iş — eski boş isleri yerine GERÇEK görev kartı.
         'aktif_isler', CASE WHEN v_durum IS NULL THEN '[]'::jsonb
           ELSE jsonb_build_array(jsonb_build_object(
                    'id', coalesce(v_run_id, '00000000-0000-0000-0000-000000000194'::uuid),
                    'tur', 'denetim',
                    'durum', v_durum,
                    'toplam', v_gorev_toplam,
                    'islenen', v_gorev_bitti,
                    'atlanan', v_gorev_atlanan,
                    'hata', v_gorev_hata,
                    'ek_sayilar', jsonb_build_object('acilan_gorev', v_gorev_acik),
                    'son_mesaj', 'Denetlenen aday: ' || v_denetlenen || ' / ' || v_toplam
                                  || ' · Kalan: ' || v_kalan
                                  || ' · Tamamlanan görev: ' || v_gorev_bitti,
                    'kota_mesaji', NULL,
                    'duzeltme_notu', NULL,
                    'created_at', v_run_created))
         END,
         -- çalışan işçiler (mevcut sorgu)
         'calisanlar', coalesce((
           SELECT jsonb_agg(jsonb_build_object(
                    'worker_id', w.worker_id, 'tur', w.tur, 'kuyruk', w.kuyruk,
                    'model', w.model, 'durum', w.durum, 'islenen', w.islenen,
                    'token_girdi', w.token_girdi, 'token_cikti', w.token_cikti,
                    'son_mesaj', w.son_mesaj,
                    'canli', w.guncellendi_at > now() - interval '3 minutes'))
             FROM public.admin_toplu_denetim_worker_saglik w
            WHERE w.guncellendi_at > now() - interval '1 day'
           ), '[]'::jsonb)
       );
END;
$fn$;

-- Yeni kural-10 alanları için izinler DEĞİŞMİYOR (aynı fonksiyon); GRANT korundu.
GRANT EXECUTE ON FUNCTION public.admin_toplu_denetim_pano_ozeti(
  uuid, smallint[], uuid, uuid[], uuid, text, uuid, boolean) TO authenticated, service_role;

COMMIT;
