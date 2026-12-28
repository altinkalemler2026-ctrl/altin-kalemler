-- ============================================================================
-- qa171_fixture_taze_ortam.sql  — AK-09 YENİDEN KURUM (yalnız TEST DB)
-- ============================================================================
-- AK-08 raporu, qa171 kabul takımının taze (temiz zincir) ortamlarda
-- T01/T16'da başarısız olduğunu ve bunların QA FIXTURE eksikliğinden
-- kaynaklandığını ölçtü:
--   1) public.qa_weekly_subtopic_suitability — 169 QA eklentisi; CANLIDA
--      YOKTUR, canlıya TAŞINMAZ. 171 private._q171_suitable_from bunu
--      undefined_table olarak zararsız karşılar; test POZİTIF uygunluk
--      dalını doğrulamak için tabloya + mat914→I=6 kaydına muhtaçtır.
--   2) 162 plan sürümleri (draft→hedef→published): K6-MAT kasa hedefi
--      (mat914) ve K9-BİY hedefi (en işlenmiş alt konu). T16 probe'u
--      "yayınlanmış hedef" okur; taze zincirde yayınlı plan yoktur.
-- AK-08 fixture'lı qa dosyasını kendisi güncellemişti; bu dosya o fixture
-- katmanının AK-09 yeniden inşasıdır (AK-08 export'una dahil değildi).
--
-- Kalıcılık: TEST DB'de KALICI kurulur (qa171 kendi transaction'ını
-- ROLLBACK eder; fixture kalır). Canlıya/asla main'e uygulanmaz.
-- Idempotent: tekrar kurulum no-op / on-conflict güncelleme.
-- ============================================================================
\set ON_ERROR_STOP on
BEGIN;

-- (1) 169 QA eklentisi: uygunluk istisna tablosu
CREATE TABLE IF NOT EXISTS public.qa_weekly_subtopic_suitability (
  subtopic_id     uuid PRIMARY KEY REFERENCES public.subtopics (id) ON DELETE CASCADE,
  suitable_from_i smallint NOT NULL CHECK (suitable_from_i BETWEEN 1 AND 37)
);

INSERT INTO public.qa_weekly_subtopic_suitability (subtopic_id, suitable_from_i)
VALUES ('a6090000-0000-4000-8000-000000000004', 6)   -- mat914 → I=6 (AK-08 ölçümü)
ON CONFLICT (subtopic_id) DO UPDATE SET suitable_from_i = EXCLUDED.suitable_from_i;

-- (2) 162 yayınlanmış plan sürümleri + hedefler
DO $fx$
DECLARE
  c_mat        constant uuid := '430903f3-527e-4e12-b7e8-ac0afdb784aa';
  c_bio        constant uuid := '71191e01-220a-4682-9351-3d62631308d2';
  c_sub_mat914 constant uuid := 'a6090000-0000-4000-8000-000000000004';
  v_mat_k6     uuid;
  v_bio_k9     uuid;
  v_sub_past   uuid;
  v_ver_mat    uuid := '171f171f-0000-4000-8000-000000000001';
  v_ver_bio    uuid := '171f171f-0000-4000-8000-000000000002';
BEGIN
  SELECT id INTO v_mat_k6 FROM public.question_vaults WHERE vault_code = '9.Matematik.orta.06';
  SELECT id INTO v_bio_k9 FROM public.question_vaults WHERE vault_code = '10.Biyoloji.kolay.09';
  IF v_mat_k6 IS NULL OR v_bio_k9 IS NULL THEN
    RAISE EXCEPTION 'FIXTURE FAIL: hedef haftalık kasalar yok (161 seed koşmalı).';
  END IF;

  SELECT m.subtopic_id INTO v_sub_past
    FROM public.curriculum_subtopic_week_map m
   WHERE m.academic_year = '2026-2027' AND m.grade_level = 10 AND m.subject_id = c_bio
   ORDER BY m.first_instruction_week ASC LIMIT 1;
  IF v_sub_past IS NULL THEN
    RAISE EXCEPTION 'FIXTURE FAIL: Biyoloji 10 en-işlenmiş alt konu çözülemedi (160 seed koşmalı).';
  END IF;

  -- 162 tetikleri: hedef YALNIZ draft sürümde eklenir; yayın ayrı geçiştir
  -- (AK-08 notundaki "draft→hedef→published" sırası budur).
  -- K6-MAT: draft + mat914 hedefi + yayın
  INSERT INTO public.vault_plan_versions
    (id, academic_year, vault_id, version_no, status, reason)
  VALUES
    (v_ver_mat, '2026-2027', v_mat_k6, 1, 'draft', 'QA171 taze ortam fixture')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.vault_subtopic_targets (version_id, subtopic_id, question_target)
  VALUES (v_ver_mat, c_sub_mat914, 12)
  ON CONFLICT (version_id, subtopic_id) DO NOTHING;

  UPDATE public.vault_plan_versions
     SET status = 'published', published_at = now()
   WHERE id = v_ver_mat AND status = 'draft';

  -- K9-BİY: draft + en işlenmiş alt konu hedefi + yayın
  INSERT INTO public.vault_plan_versions
    (id, academic_year, vault_id, version_no, status, reason)
  VALUES
    (v_ver_bio, '2026-2027', v_bio_k9, 1, 'draft', 'QA171 taze ortam fixture')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.vault_subtopic_targets (version_id, subtopic_id, question_target)
  VALUES (v_ver_bio, v_sub_past, 12)
  ON CONFLICT (version_id, subtopic_id) DO NOTHING;

  UPDATE public.vault_plan_versions
     SET status = 'published', published_at = now()
   WHERE id = v_ver_bio AND status = 'draft';

  RAISE NOTICE 'QA171 FIXTURE OK: suitability(mat914→6) + K6-MAT/K9-BİY published hedefler';
END
$fx$;

COMMIT;
