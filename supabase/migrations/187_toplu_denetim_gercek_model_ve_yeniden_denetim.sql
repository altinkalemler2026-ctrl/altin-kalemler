-- ============================================================
-- 187 — GERÇEK MODEL KANALI + DÜZELTME SONRASI OTOMATİK YENİDEN DENETİM
--
-- 1) İş tablosu varsayılan modeli: opencode-go aboneliği sona erdi;
--    gerçek kanal yerel OpenCode CLI üzerinden evren sağlayıcısını kullanır.
-- 2) Düzeltme kabulü (174: status->'accepted') sonrası karantina
--    kapılarının OTOMATİK yeniden denetime açılması:
--      - karar verilmemiş (human_decision IS NULL) kapı çalıştırmaları
--        arşivlenip başlangıç durumuna sıfırlanır;
--      - insan kararı verilmiş kapılar OLDUĞU GİBİ kalır (133:
--        'human_decided' sözleşmesi);
--      - askıda kalan eski görevler 'skipped' işaretlenir.
--    Operatör sıradaki toplu denetim işini açtığında aday MÜKERRER
--    sayılmaz ve fiilen yeniden denetlenir.
-- 3) Pano sayacı 'otomatik_duzeltilerek_gecen': düzeltmesi UYGULANMIŞ
--    ('accepted') istekleri sayar ('answered' yanıltıcıydı — düzeltme
--    henüz uygulanmamıştı).
-- ============================================================
BEGIN;

-- 1) Varsayılan model — gerçek kanal kimliği -------------------------------
ALTER TABLE public.admin_toplu_denetim_isleri
  ALTER COLUMN model SET DEFAULT 'evren/qwen3.8-flash-next';

-- 2) Düzeltme kabulü → otomatik yeniden denetim ----------------------------
CREATE OR REPLACE FUNCTION private.toplu_denetim_duzeltme_yeniden_denetim()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
declare
  v_staging uuid := NEW.staging_question_id;
  v_key     text;
begin
  SELECT coalesce(nullif(btrim(s.proposed_correct_answer), ''), 'A')
    INTO v_key
    FROM public.ai_question_staging s
   WHERE s.id = v_staging;

  -- Cevap kapısı: arşivle + solver_1'e döndür (insan kararı varsa dokunma).
  UPDATE public.ai_answer_verification_runs r
     SET metadata = coalesce(r.metadata, '{}'::jsonb) || jsonb_build_object(
           'pre_reaudit', jsonb_build_object(
             'consensus_status', r.consensus_status,
             'proposed_answer', r.proposed_answer,
             'solver_1_answer', r.solver_1_answer,
             'solver_2_answer', r.solver_2_answer,
             'consensus_answer', r.consensus_answer,
             'archived_at', now())),
         proposed_answer = v_key,
         solver_1_answer = NULL, solver_1_confidence = NULL,
         solver_1_provider = NULL, solver_1_model = NULL,
         solver_1_prompt_version = NULL, solver_1_reasoning_summary = NULL,
         solver_1_result = '{}'::jsonb, solver_1_completed_at = NULL,
         solver_2_answer = NULL, solver_2_confidence = NULL,
         solver_2_provider = NULL, solver_2_model = NULL,
         solver_2_prompt_version = NULL, solver_2_reasoning_summary = NULL,
         solver_2_result = '{}'::jsonb, solver_2_completed_at = NULL,
         consensus_answer = NULL,
         consensus_status = 'waiting_solver_1',
         human_review_required = false
   WHERE r.staging_question_id = v_staging
     AND r.human_decision IS NULL;

  -- Müfredat kapısı: arşivle + reviewer_1'e döndür.
  UPDATE public.ai_curriculum_fit_runs r
     SET metadata = CASE WHEN coalesce(r.metadata, '{}'::jsonb) = '{}'::jsonb
                         THEN '{}'::jsonb
                         ELSE jsonb_build_object('pre_reaudit',
                               coalesce(r.metadata, '{}'::jsonb)
                               || jsonb_build_object('status', r.status))
                    END,
         status = 'waiting_reviewer_1',
         human_review_required = false
   WHERE r.staging_question_id = v_staging
     AND r.human_decision IS NULL;

  -- Kalite kapısı: arşivle + reviewer_1'e döndür.
  UPDATE public.ai_question_quality_runs r
     SET metadata = CASE WHEN coalesce(r.metadata, '{}'::jsonb) = '{}'::jsonb
                         THEN '{}'::jsonb
                         ELSE jsonb_build_object('pre_reaudit',
                               coalesce(r.metadata, '{}'::jsonb)
                               || jsonb_build_object('status', r.status))
                    END,
         status = 'waiting_reviewer_1',
         consensus_quality_score = NULL,
         human_review_required = false
   WHERE r.staging_question_id = v_staging
     AND r.human_decision IS NULL;

  -- Askıda kalan eski kapı görevleri geçersizdir (eski run durumu üzerineydi).
  UPDATE public.admin_bulk_gate_tasks t
     SET status = 'skipped',
         error_code = 'yeniden_duzeltme',
         error_message = 'Düzeltme kabulü: eski kapı görevi geçersizleşti.',
         lease_expires_at = NULL
   WHERE t.staging_question_id = v_staging
     AND t.status IN ('pending', 'running');

  -- Aday üzerinde iz bırak (pano/rapor ayrıştırabilsin).
  UPDATE public.ai_question_staging s
     SET metadata = coalesce(s.metadata, '{}'::jsonb) || jsonb_build_object(
           'yeniden_denetim_gerekiyor', true,
           'yeniden_denetim_sebebi', 'duzeltme_kabul_edildi',
           'yeniden_denetim_at', now())
   WHERE s.id = v_staging;

  RETURN NEW;
end;
$fn$;

REVOKE ALL ON FUNCTION private.toplu_denetim_duzeltme_yeniden_denetim() FROM PUBLIC;

DROP TRIGGER IF EXISTS candidate_correction_reaudit_on_accept
  ON public.candidate_correction_requests;

CREATE TRIGGER candidate_correction_reaudit_on_accept
  AFTER UPDATE OF status ON public.candidate_correction_requests
  FOR EACH ROW
  WHEN (NEW.status = 'accepted' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION private.toplu_denetim_duzeltme_yeniden_denetim();

COMMIT;

SELECT '187 uygulandi' AS sonuc,
       (SELECT setting FROM pg_settings WHERE name='server_version') IS NOT NULL AS ok;

-- 3) Pano: 'otomatik_duzeltilerek_gecen' artık UYGULANMIŞ düzeltmeleri sayar
CREATE OR REPLACE FUNCTION public.admin_toplu_denetim_pano_ozeti(
  p_subject_id uuid,
  p_grades smallint[] DEFAULT NULL,
  p_topic_id uuid DEFAULT NULL,
  p_topic_ids uuid[] DEFAULT NULL,
  p_subtopic_id uuid DEFAULT NULL,
  p_difficulty text DEFAULT NULL,
  p_target_vault_id uuid DEFAULT NULL,
  p_include_test boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '30s'
AS $fn$
DECLARE
  v_uid uuid;
  v_184 jsonb;
  v_sayilar jsonb;
  v_tahmini_sn bigint;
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

  -- Grup sayaçları 184'ten (tek kaynak sınıflandırma; tek sayfa, ucuz).
  v_184 := public.admin_toplu_denetim_adaylari(
    p_subject_id, p_grades, p_topic_id, NULL, NULL, 0, 1,
    p_topic_ids, p_subtopic_id, p_difficulty, p_target_vault_id,
    p_include_test);

  WITH filtre AS (
    SELECT s.id AS staging_id, s.final_question_id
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
  )
  SELECT jsonb_build_object(
    'denetlenen_aday', count(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM public.ai_answer_verification_runs x
         WHERE x.staging_question_id = f.staging_id)
      OR EXISTS (SELECT 1 FROM public.ai_curriculum_fit_runs x
                  WHERE x.staging_question_id = f.staging_id)
      OR EXISTS (SELECT 1 FROM public.ai_question_quality_runs x
                  WHERE x.staging_question_id = f.staging_id)),
    'gorev_acilmis_aday', count(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM public.admin_bulk_gate_tasks t
         WHERE t.staging_question_id = f.staging_id)),
    'devam_ediyor_aday', count(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM public.admin_bulk_gate_tasks t
         WHERE t.staging_question_id = f.staging_id
           AND t.status IN ('pending', 'running'))),
    'duzeltmeye_gonderilen', count(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM public.candidate_correction_requests c
         WHERE c.staging_question_id = f.staging_id
           AND c.status IN ('recorded', 'dispatched'))),
    'otomatik_duzeltilerek_gecen', count(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM public.candidate_correction_requests c
         WHERE c.staging_question_id = f.staging_id
           AND c.status = 'accepted')),
    'kasaya_yerlesen', count(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM public.weekly_vault_placements wp
         WHERE wp.question_id = f.final_question_id
           AND wp.placement_status = 'active'
           AND f.final_question_id IS NOT NULL))
  ) INTO v_sayilar
  FROM filtre f;

  -- Tahmini kalan süre: en eski aktif işin hızından (saniye).
  SELECT coalesce(max(
      CASE WHEN j.islenen > 0 AND j.baslangic_at IS NOT NULL
           THEN ceil((j.toplam - j.islenen - j.atlanan - j.hata)
                     / greatest(j.islenen::numeric
                                / greatest(extract(epoch FROM
                                     now() - j.baslangic_at), 1), 0.001))
      END), 0)::bigint
    INTO v_tahmini_sn
    FROM public.admin_toplu_denetim_isleri j
   WHERE j.durum IN ('sirada', 'calisiyor', 'kota_bekliyor', 'duraklatildi');

  RETURN v_184 -> 'grup_sayilari'
    || jsonb_build_object('toplam', coalesce(v_184 -> 'toplam', '0'::jsonb))
    || v_sayilar
    || jsonb_build_object(
         'tahmini_kalan_sn', v_tahmini_sn,
         'kuyruklar', public.admin_toplu_denetim_kuyruklari(),
         'aktif_isler', coalesce((
           SELECT jsonb_agg(to_jsonb(j)) FROM (
             SELECT DISTINCT ON (tur) *
               FROM public.admin_toplu_denetim_isleri
              WHERE durum IN ('sirada', 'calisiyor', 'kota_bekliyor',
                              'duraklatildi')
              ORDER BY tur, created_at DESC
           ) j), '[]'::jsonb),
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

REVOKE ALL ON FUNCTION public.admin_toplu_denetim_pano_ozeti(
  uuid, smallint[], uuid, uuid[], uuid, text, uuid, boolean
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_toplu_denetim_pano_ozeti(
  uuid, smallint[], uuid, uuid[], uuid, text, uuid, boolean
) TO authenticated, service_role;
