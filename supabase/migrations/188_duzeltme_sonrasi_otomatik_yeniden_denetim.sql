-- ============================================================
-- 188 — OTOMATİK YENİDEN DENETİMİN GENİŞLETİLMİŞ KAPSAMI
--
-- 187 yalnız 174 düzeltme-kabul yolunu dinliyordu. Mevcut altyapıda
-- staging içeriğini DEĞİŞTİREN diğer yazma noktaları da vardır:
--   * 047 decide_teacher_review(onay) → soru metni/şıklar/anahtar
--     güncellemesi (doğrudan ai_question_staging UPDATE),
--   * 033 review_answer_verification('correct_answer_changed') →
--     proposed_correct_answer güncellemesi,
--   * operatör içerik düzenlemeleri.
-- Bu yüzden tek merkezi kural: staging İÇERİK kolonlarından biri
-- gerçekten değişirse ve aday için kapı çalıştırması varsa, insan
-- kararı verilmemiş kapılar arşivlenip sıfırlanır; eski askıda görevler
-- 'skipped' olur. Operatör sıradaki denetim işinde adayı yeniden
-- denetler (mükerrer sayılmaz).
--
-- Kapı sonuçlarının depolanma biçimi (R10 E2E kanıtıyla netleşti):
--   * cevap kapısı: solver çıktıları run SATIRLARINDA (solver_N_* kolonları)
--     → reset kolon temizliğiyle temizlenir;
--   * müfredat/kalite kapıları: gözden geçiren çıktıları AYRI ÇOCUK
--     TABLOLARDADIR (ai_curriculum_fit_reviews UNIQUE(verification_run_id,
--     reviewer_number), ai_question_quality_reviews UNIQUE(quality_run_id,
--     reviewer_number)). Sadece run durumunu sıfırlamak yetmez; yeniden
--     denetimde ikinci reviewer_1 gönderimi unique ihlali verirdi. Eski
--     çocuk kayıtlar SİLİNMEDEN önce run metadata'sına
--     'pre_reaudit_reviews' olarak arşivlenir (denetim izi korunur).
-- ============================================================
BEGIN;

-- 1) Çekirdek: kapıları arşivle + sıfırla (187 mantığının merkezi hali)
CREATE OR REPLACE FUNCTION private.toplu_denetim_kaplari_sifirla(
  p_staging uuid,
  p_sebep text
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
declare
  v_key   text;
  v_sayi  integer := 0;
  v_artis integer := 0;
begin
  SELECT coalesce(nullif(btrim(s.proposed_correct_answer), ''), 'A')
    INTO v_key
    FROM public.ai_question_staging s
   WHERE s.id = p_staging;

  -- Cevap kapısı: solver çıktıları run satırındadır; arşivle + solver_1'e dön.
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
   WHERE r.staging_question_id = p_staging
     AND r.human_decision IS NULL
     AND r.consensus_status <> 'waiting_solver_1';
  GET DIAGNOSTICS v_sayi = ROW_COUNT;

  -- Müfredat kapısı: eski reviewer kayıtlarını arşivle, sil, sıfırla.
  UPDATE public.ai_curriculum_fit_runs r
     SET metadata = coalesce(r.metadata, '{}'::jsonb) || jsonb_build_object(
           'pre_reaudit_status', r.status,
           'pre_reaudit_reviews', coalesce((
             SELECT jsonb_agg(to_jsonb(rv) ORDER BY rv.reviewer_number)
               FROM public.ai_curriculum_fit_reviews rv
              WHERE rv.verification_run_id = r.id), '[]'::jsonb),
           'pre_reaudit_at', now()),
         status = 'waiting_reviewer_1',
         human_review_required = false
   WHERE r.staging_question_id = p_staging
     AND r.human_decision IS NULL
     AND (r.status <> 'waiting_reviewer_1'
          OR EXISTS (SELECT 1 FROM public.ai_curriculum_fit_reviews rv
                      WHERE rv.verification_run_id = r.id));
  GET DIAGNOSTICS v_artis = ROW_COUNT;
  v_sayi := v_sayi + v_artis;

  DELETE FROM public.ai_curriculum_fit_reviews rv
   USING public.ai_curriculum_fit_runs r
   WHERE r.id = rv.verification_run_id
     AND r.staging_question_id = p_staging
     AND r.human_decision IS NULL;

  -- Kalite kapısı: aynı düzen kalite tablosu için.
  UPDATE public.ai_question_quality_runs r
     SET metadata = coalesce(r.metadata, '{}'::jsonb) || jsonb_build_object(
           'pre_reaudit_status', r.status,
           'pre_reaudit_reviews', coalesce((
             SELECT jsonb_agg(to_jsonb(qv) ORDER BY qv.reviewer_number)
               FROM public.ai_question_quality_reviews qv
              WHERE qv.quality_run_id = r.id), '[]'::jsonb),
           'pre_reaudit_at', now()),
         status = 'waiting_reviewer_1',
         consensus_quality_score = NULL,
         human_review_required = false
   WHERE r.staging_question_id = p_staging
     AND r.human_decision IS NULL
     AND (r.status <> 'waiting_reviewer_1'
          OR EXISTS (SELECT 1 FROM public.ai_question_quality_reviews qv
                      WHERE qv.quality_run_id = r.id));
  GET DIAGNOSTICS v_artis = ROW_COUNT;
  v_sayi := v_sayi + v_artis;

  DELETE FROM public.ai_question_quality_reviews qv
   USING public.ai_question_quality_runs r
   WHERE r.id = qv.quality_run_id
     AND r.staging_question_id = p_staging
     AND r.human_decision IS NULL;

  -- Cevap kapısında solver_1 bekleniyor bile olsa çocuk kayıt bırakma
  -- garantisi: resetlenmiş staging'lerdeki askıda görevler geçersizdir.
  IF v_sayi > 0 THEN
    UPDATE public.admin_bulk_gate_tasks t
       SET status = 'skipped',
           error_code = 'yeniden_duzeltme',
           error_message = 'İçerik/düzeltme değişikliği: eski kapı görevi geçersizleşti.',
           lease_expires_at = NULL
     WHERE t.staging_question_id = p_staging
       AND t.status IN ('pending', 'running');

    UPDATE public.ai_question_staging s
       SET metadata = coalesce(s.metadata, '{}'::jsonb) || jsonb_build_object(
             'yeniden_denetim_gerekiyor', true,
             'yeniden_denetim_sebebi', p_sebep,
             'yeniden_denetim_at', now())
     WHERE s.id = p_staging;
  END IF;

  RETURN v_sayi;
end;
$fn$;

REVOKE ALL ON FUNCTION private.toplu_denetim_kaplari_sifirla(uuid, text) FROM PUBLIC;

-- 2) 187 tetikçisi çekirdeğe delege edilir (kabul yolu davranışı aynı).
CREATE OR REPLACE FUNCTION private.toplu_denetim_duzeltme_yeniden_denetim()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
begin
  PERFORM private.toplu_denetim_kaplari_sifirla(
    NEW.staging_question_id, 'duzeltme_kabul_edildi');
  RETURN NEW;
end;
$fn$;

REVOKE ALL ON FUNCTION private.toplu_denetim_duzeltme_yeniden_denetim() FROM PUBLIC;

-- 3) Genel içerik tetikçisi: metin/şıklar/anahtar değişirse yeniden denetim.
CREATE OR REPLACE FUNCTION private.toplu_denetim_icerik_yeniden_denetim()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
begin
  PERFORM private.toplu_denetim_kaplari_sifirla(NEW.id, 'icerik_degisti');
  RETURN NEW;
end;
$fn$;

REVOKE ALL ON FUNCTION private.toplu_denetim_icerik_yeniden_denetim() FROM PUBLIC;

DROP TRIGGER IF EXISTS ai_question_staging_reaudit_on_content
  ON public.ai_question_staging;

CREATE TRIGGER ai_question_staging_reaudit_on_content
  AFTER UPDATE OF question_text, option_a, option_b, option_c, option_d,
              option_e, proposed_correct_answer
  ON public.ai_question_staging
  FOR EACH ROW
  WHEN (
    OLD.question_text IS DISTINCT FROM NEW.question_text
    OR OLD.option_a IS DISTINCT FROM NEW.option_a
    OR OLD.option_b IS DISTINCT FROM NEW.option_b
    OR OLD.option_c IS DISTINCT FROM NEW.option_c
    OR OLD.option_d IS DISTINCT FROM NEW.option_d
    OR OLD.option_e IS DISTINCT FROM NEW.option_e
    OR OLD.proposed_correct_answer IS DISTINCT FROM NEW.proposed_correct_answer
  )
  EXECUTE FUNCTION private.toplu_denetim_icerik_yeniden_denetim();

COMMIT;

SELECT '188r2 uygulandi' AS sonuc;
