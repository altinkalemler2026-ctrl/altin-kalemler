-- ============================================================
-- 193 — OTO MATİK DÜZELTME: BASİT YAZIM HATASI + KESİN CEVAP
--        ANAHTARI HATASI (KULLANICI KARARI R12, 2026-12-16)
--
-- "Basit yazım hataları ve kesin olarak doğrulanabilen cevap anahtarı
-- hataları öğretmene gönderilmeden otomatik düzeltilir." (R12 talimatı)
--
-- CEVAP DOĞRULUĞU ve BİLİMSEL DOĞRULUK KONTROLLERİ KORUNUR:
--   * Cevap anahtarı yalnız İKİ bağımsız kör çözümlemenin BİREBİR aynı
--     cevapta konsensüse vardığı (answer_mismatch) ve İKİ çözümlemenin de
--     kapı eşiği (0.90 — DEĞİŞMEZ) güveninin üzerinde olduğu durumda
--     değişir. Tek çözümlemeli/uzlaşısız/düşük-güvenli hiçbir şey
--     değişmez; karantina/insan yolları aynen durur.
--   * Yazım düzeltmesi yalnız quality koşumu 'language_problem' iken ve
--     İKİ kör gözlemcinin BİREBİR aynı düzeltilmiş metnini önermesiyle
--     uygulanır. Bilimsel/hakikat/yaş/eksik-bilgi bayraklarından HANGİSİ
--     true ise otomatik yol KAPALIDIR. Deterministik güvenlik kapısı
--     rakamları, satır yapısını ve büyük metin değişimini engeller.
--
-- Denetim izi: run.metadata.otomatik_duzeltme damgası + admin_audit_log
-- satırı. teacher/CEO istei (candidate_correction_requests) OLUŞMAZ —
-- tanım gereği "öğretmene gönderilmeden". 188 yeniden-denetim tetikleyicisi
-- yalnız bu fonksiyonun kendi transaction'ındaki app.otomatik_duzeltme
-- yerel bayrağıyla atlanır (konsensüs zaten taze; kendi kendini tetikleme
-- döngüsü oluşmasın). Başka hiçbir güncelleme bayrağı göremez.
-- ============================================================
BEGIN;

-- Her yığında deterministik çözüm: uzantı PUBLIC şemasına sabitlenir ve
-- guvenli fonksiyonu SET search_path = pg_catalog, public ile bulur.
CREATE EXTENSION IF NOT EXISTS fuzzystrmatch WITH SCHEMA public;

-- ------------------------------------------------------------
-- 1) Deterministik yazım-güvenlik kapısı. NULL = güvenli.
--    Rakamlar (matematik) ve satır yapısı AYNEN kalmalı; fark yalnız
--    kısa, karakter düzeyinde bir yazım düzeltmesi olmalı.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.otomatik_duzeltme_guvenli(
  p_eski text, p_yeni text
) RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, public
AS $fn$
  SELECT CASE
    WHEN p_eski IS NULL OR p_yeni IS NULL             THEN 'alan-eksik'
    WHEN btrim(p_eski) = '' OR btrim(p_yeni) = ''     THEN 'bos-metin'
    WHEN btrim(p_eski) = btrim(p_yeni)                THEN 'degisiklik-yok'
    WHEN abs(char_length(p_eski) - char_length(p_yeni)) > 2
                                                      THEN 'uzunluk-farki'
    WHEN levenshtein(p_eski, p_yeni)
         > greatest(3, char_length(p_eski) / 8)       THEN 'mesafe-buyuk'
    WHEN regexp_replace(p_eski, '[^0-9]', '', 'g')
      <> regexp_replace(p_yeni, '[^0-9]', '', 'g')    THEN 'rakamlar-degisti'
    WHEN (length(p_eski) - length(replace(p_eski, E'\n', '')))
      <> (length(p_yeni) - length(replace(p_yeni, E'\n', '')))
                                                      THEN 'satir-yapisi-degisti'
    ELSE NULL
  END;
$fn$;

REVOKE ALL ON FUNCTION private.otomatik_duzeltme_guvenli(text, text)
  FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------
-- 2) 188 yeniden-denetim tetikleyicisi: yalnız otomatik-düzeltme
--    transaction bayrağında atlar; insan/admin değişiklikleri AYNEN
--    yeniden denetim başlatır.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.toplu_denetim_icerik_yeniden_denetim()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  -- R12: otomatik düzeltme (bulk_gate_otomatik_duzeltme) kendi konsensüs
  -- kanıtıyla uygulandığı için kapıları sıfırlamaz; insan düzenlemeleri
  -- eskisi gibi her zaman yeniden denetim ister.
  IF coalesce(current_setting('app.otomatik_duzeltme', true), '') = 'on' THEN
    RETURN NEW;
  END IF;

  PERFORM private.toplu_denetim_kaplari_sifirla(NEW.id, 'icerik_degisti');

  IF NEW.staging_status = 'promoted' THEN
    UPDATE public.question_vault_memberships m
       SET metadata = coalesce(m.metadata, '{}'::jsonb)
             || jsonb_build_object(
                  'staging_icerik_degisti', true,
                  'staging_degisim_at', now(),
                  'uyari', 'Kasa kopyası eski içeriği taşır; staging içeriği sonradan değişti.'),
           updated_at = now()
      FROM public.questions q
     WHERE q.question_code = btrim(NEW.proposed_question_code)
       AND m.question_id = q.id
       AND m.membership_status = 'active';
  END IF;

  RETURN NEW;
END;
$function$;

-- ------------------------------------------------------------
-- 3) Otomatik düzeltme RPC'si (yalnız service_role — worker kancası).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.bulk_gate_otomatik_duzeltme(
  p_staging_question_id uuid,
  p_gate text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $fn$
DECLARE
  v_run  record;
  v_stg  public.ai_question_staging%rowtype;
  v_r1   record;
  v_r2   record;
  v_c1   jsonb;
  v_c2   jsonb;
  v_k    text;
  v_hata text;
  v_eski text;
  v_yeni text;
  v_hedef text;
  v_alanlar jsonb := '{}'::jsonb;
  v_kanit  jsonb;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required.' USING ERRCODE = '42501';
  END IF;

  IF p_gate NOT IN ('answer', 'quality') THEN
    RETURN jsonb_build_object('durum', 'gecersiz-kapi');
  END IF;

  SELECT * INTO v_stg
    FROM public.ai_question_staging
   WHERE id = p_staging_question_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('durum', 'aday-yok');
  END IF;

  -- ================= CEVAP ANAHTARI YOLU =================
  IF p_gate = 'answer' THEN
    SELECT * INTO v_run
      FROM public.ai_answer_verification_runs
     WHERE staging_question_id = p_staging_question_id
       AND consensus_status = 'answer_mismatch'
       AND human_decision IS NULL
       AND coalesce(metadata ->> 'otomatik_duzeltme', '') = ''
     ORDER BY created_at DESC
     LIMIT 1
     FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('durum', 'kosul-yok');
    END IF;

    v_hata := CASE
      WHEN v_run.solver_1_answer IS DISTINCT FROM v_run.solver_2_answer
        OR v_run.solver_1_answer IS DISTINCT FROM v_run.consensus_answer
                                              THEN 'çözümleyiciler-uzlaşmadı'
      WHEN upper(btrim(coalesce(v_run.consensus_answer,'')))
           NOT IN ('A','B','C','D','E')       THEN 'konsensüs-şıkkı-geçersiz'
      -- NULL güven ASLA eşik-üstü sayılmaz (NULL < x WHEN'i tetiklemez →
      -- coalesce ile kanıtsız kayıt açıkça reddedilir).
      WHEN coalesce(v_run.solver_1_confidence, -1) < v_run.minimum_confidence
        OR coalesce(v_run.solver_2_confidence, -1) < v_run.minimum_confidence
                                              THEN 'güven-eşiği-altı'
      WHEN v_stg.proposed_correct_answer IS DISTINCT FROM v_run.proposed_answer
                                              THEN 'anahtar-başka-el-değmiş'
    END;
    IF v_hata IS NOT NULL THEN
      RETURN jsonb_build_object('durum','kosul-saglanmadi','neden',v_hata);
    END IF;

    v_yeni := upper(btrim(v_run.consensus_answer));
    v_hedef := CASE v_yeni
      WHEN 'A' THEN v_stg.option_a WHEN 'B' THEN v_stg.option_b
      WHEN 'C' THEN v_stg.option_c WHEN 'D' THEN v_stg.option_d
      ELSE v_stg.option_e END;
    IF btrim(coalesce(v_hedef, '')) = '' THEN
      RETURN jsonb_build_object('durum','kosul-saglanmadi','neden','hedef-sık-boş');
    END IF;

    v_eski := v_stg.proposed_correct_answer;
    PERFORM set_config('app.otomatik_duzeltme', 'on', true);
    UPDATE public.ai_question_staging
       SET proposed_correct_answer = v_yeni,
           updated_at = now()
     WHERE id = p_staging_question_id;
    PERFORM set_config('app.otomatik_duzeltme', 'off', true);

    UPDATE public.ai_answer_verification_runs
       SET consensus_status = 'verified',
           human_review_required = false,
           updated_at = now(),
           metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
             'otomatik_duzeltme', jsonb_build_object(
               'tur', 'cevap_anahtari',
               'eski_anahtar', v_eski,
               'yeni_anahtar', v_yeni,
               'kaynak', 'iki-bagimsiz-kor-cozumleme-konsensusu',
               'kanit', jsonb_build_object(
                 'solver_1', jsonb_build_object('cevap', v_run.solver_1_answer, 'guven', v_run.solver_1_confidence, 'model', v_run.solver_1_model),
                 'solver_2', jsonb_build_object('cevap', v_run.solver_2_answer, 'guven', v_run.solver_2_confidence, 'model', v_run.solver_2_model)),
               'esik', v_run.minimum_confidence,
               'uygulama_at', now()))
     WHERE id = v_run.id;

    INSERT INTO public.admin_audit_log
      (actor_user_id, action_code, entity_type, entity_id, before_data, after_data)
    VALUES
      (NULL, 'bulk_gate_otomatik_duzeltme', 'ai_question_staging',
       p_staging_question_id,
       jsonb_build_object('proposed_correct_answer', v_eski),
       jsonb_build_object('proposed_correct_answer', v_yeni,
                          'run_id', v_run.id,
                          'kaynak', 'r12-otomatik-duzeltme'));

    RETURN jsonb_build_object('durum','uygulandi','tur','cevap_anahtari',
      'eski_anahtar', v_eski, 'yeni_anahtar', v_yeni, 'run_id', v_run.id);
  END IF;

  -- ================= YAZIM HATASI YOLU =================
  SELECT * INTO v_run
    FROM public.ai_question_quality_runs
   WHERE staging_question_id = p_staging_question_id
     AND status = 'language_problem'
     AND human_decision IS NULL
     AND coalesce(metadata ->> 'otomatik_duzeltme', '') = ''
   ORDER BY created_at DESC
   LIMIT 1
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('durum', 'kosul-yok');
  END IF;

  SELECT * INTO v_r1 FROM public.ai_question_quality_reviews
   WHERE quality_run_id = v_run.id AND reviewer_number = 1;
  SELECT * INTO v_r2 FROM public.ai_question_quality_reviews
   WHERE quality_run_id = v_run.id AND reviewer_number = 2;
  IF v_r1.id IS NULL OR v_r2.id IS NULL THEN
    RETURN jsonb_build_object('durum','kosul-saglanmadi','neden','iki-gozlemci-eksik');
  END IF;

  -- Bilimsel doğruluk + içerik bayrakları: hangisi true ise otomatik YOK.
  IF (v_r1.scientific_error_detected OR v_r2.scientific_error_detected
      OR v_r1.factual_error_detected OR v_r2.factual_error_detected
      OR v_r1.age_inappropriate_language OR v_r2.age_inappropriate_language
      OR v_r1.missing_information_detected OR v_r2.missing_information_detected
      OR v_r1.unnecessary_information_problem OR v_r2.unnecessary_information_problem
      OR v_r1.ambiguous_wording OR v_r2.ambiguous_wording
      OR v_r1.multiple_correct_answer_risk OR v_r2.multiple_correct_answer_risk
      OR v_r1.no_correct_answer_risk OR v_r2.no_correct_answer_risk
      OR v_r1.misleading_option_risk OR v_r2.misleading_option_risk)
  THEN
    RETURN jsonb_build_object('durum','kosul-saglanmadi','neden','içerik-bayragı-var');
  END IF;

  v_c1 := coalesce(v_r1.metadata -> 'client_reply' -> 'duzeltmeOnerisi',
                   v_r1.metadata -> 'duzeltme_onerisi');
  v_c2 := coalesce(v_r2.metadata -> 'client_reply' -> 'duzeltmeOnerisi',
                   v_r2.metadata -> 'duzeltme_onerisi');
  -- NULL-GUVENLI: bir oneri NULL ise jsonb_typeof(NULL)=NULL ve 'NULL <> object'
  -- IFadesi NULL (TRUE degil) olur; OR zinciri NULL kalip guard ATLANIRDA (fail-open).
  -- IS NULL / IS DISTINCT FROM bunu kapatir.
  IF v_c1 IS NULL OR v_c2 IS NULL
     OR jsonb_typeof(v_c1) IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_c2) IS DISTINCT FROM 'object'
     OR v_c1 = '{}'::jsonb OR v_c2 = '{}'::jsonb THEN
    RETURN jsonb_build_object('durum','kosul-saglanmadi','neden','duzeltme-onerisi-yok');
  END IF;

  -- İki kör gözlemci BİREBİR aynı önermeli (aynı anahtar kümesi + aynı metinler).
  -- (jsonb - jsonb operatörü PostgreSQL'de YOKTUR; birebir eşitlik doğrudan
  --  jsonb karşılaştırmasıyla kurulur — anahtar kümesi + değerler birlikte.)
  IF v_c1 <> v_c2 THEN
    RETURN jsonb_build_object('durum','kosul-saglanmadi','neden','oneriler-aynı-değil');
  END IF;

  -- Yalnız beyaz-liste alanlar. (jsonb - text[] anahtarları düşürür.)
  IF (v_c1 - ARRAY['question_text','option_a','option_b','option_c',
                   'option_d','option_e']::text[]) <> '{}'::jsonb THEN
    RETURN jsonb_build_object('durum','kosul-saglanmadi','neden','alan-beyaz-liste-dışı');
  END IF;

  -- Staging incelemelerden sonra değişmemiş olmalı (taze içerik fensi).
  IF v_stg.updated_at > greatest(v_r1.created_at, v_r2.created_at) THEN
    RETURN jsonb_build_object('durum','kosul-saglanmadi','neden','içerik-surumu-yeni');
  END IF;

  -- Deterministik güvenlik kapısı (alan bazında) + değer eşitliği.
  FOR v_k IN SELECT jsonb_object_keys(v_c1) LOOP
    v_yeni := NULLIF(btrim(v_c1 ->> v_k), '');
    IF v_yeni IS NULL OR (v_c1 -> v_k) <> (v_c2 -> v_k) THEN
      RETURN jsonb_build_object('durum','kosul-saglanmadi','neden','metin-eşitsiz-veya-boş','alan',v_k);
    END IF;
    v_eski := CASE v_k
      WHEN 'question_text' THEN v_stg.question_text
      WHEN 'option_a' THEN v_stg.option_a WHEN 'option_b' THEN v_stg.option_b
      WHEN 'option_c' THEN v_stg.option_c WHEN 'option_d' THEN v_stg.option_d
      ELSE v_stg.option_e END;
    v_hata := private.otomatik_duzeltme_guvenli(v_eski, v_yeni);
    IF v_hata IS NOT NULL THEN
      RETURN jsonb_build_object('durum','kosul-saglanmadi','neden',v_hata,'alan',v_k);
    END IF;
    v_alanlar := v_alanlar || jsonb_build_object(v_k, jsonb_build_object('eski', v_eski, 'yeni', v_yeni));
  END LOOP;

  -- FAIL-CLOSED geri-cekilmez emniyet: dongu HIC alan toplamadiysa (or. v_c1 NULL
  -- iken yukaridaki guard bir sekilde atlanirsa jsonb_object_keys(NULL) 0 satir
  -- dondurur) ASLA 'verified'e gecme; kosul-yok don. Bos-uygulama imkansizlasir.
  -- v_alanlar bos nesne olarak baslar ('{}'), dolayisiyla kontrol de '{}' ile.
  IF v_alanlar = '{}'::jsonb THEN
    RETURN jsonb_build_object('durum','kosul-saglanmadi','neden','uygulanacak-alan-yok');
  END IF;

  PERFORM set_config('app.otomatik_duzeltme', 'on', true);
  UPDATE public.ai_question_staging
     SET question_text = CASE WHEN v_c1 ? 'question_text'
               THEN btrim(v_c1 ->> 'question_text') ELSE question_text END,
         option_a = CASE WHEN v_c1 ? 'option_a'
               THEN btrim(v_c1 ->> 'option_a') ELSE option_a END,
         option_b = CASE WHEN v_c1 ? 'option_b'
               THEN btrim(v_c1 ->> 'option_b') ELSE option_b END,
         option_c = CASE WHEN v_c1 ? 'option_c'
               THEN btrim(v_c1 ->> 'option_c') ELSE option_c END,
         option_d = CASE WHEN v_c1 ? 'option_d'
               THEN btrim(v_c1 ->> 'option_d') ELSE option_d END,
         option_e = CASE WHEN v_c1 ? 'option_e'
               THEN btrim(v_c1 ->> 'option_e') ELSE option_e END,
         updated_at = now()
   WHERE id = p_staging_question_id;
  PERFORM set_config('app.otomatik_duzeltme', 'off', true);

  UPDATE public.ai_question_quality_runs
     SET status = 'verified',
         human_review_required = false,
         updated_at = now(),
         metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
           'otomatik_duzeltme', jsonb_build_object(
             'tur', 'basit_yazim_hatasi',
             'kaynak', 'iki-kor-gozlemcinin-birebir-ayni-duzeltme-onerisi',
             'alanlar', v_alanlar,
             'gozlemciler', jsonb_build_array(
               jsonb_build_object('model', v_r1.model_name, 'guven', v_r1.confidence_score),
               jsonb_build_object('model', v_r2.model_name, 'guven', v_r2.confidence_score)),
             'uygulama_at', now()))
   WHERE id = v_run.id;

  INSERT INTO public.admin_audit_log
    (actor_user_id, action_code, entity_type, entity_id, before_data, after_data)
  VALUES
    (NULL, 'bulk_gate_otomatik_duzeltme', 'ai_question_staging',
     p_staging_question_id,
     jsonb_build_object('alanlar', (SELECT jsonb_object_agg(k, (v_alanlar -> k) ->> 'eski')
                                    FROM jsonb_object_keys(v_alanlar) k)),
     jsonb_build_object('alanlar', (SELECT jsonb_object_agg(k, (v_alanlar -> k) ->> 'yeni')
                                    FROM jsonb_object_keys(v_alanlar) k),
                        'run_id', v_run.id,
                        'kaynak', 'r12-otomatik-duzeltme'));

  RETURN jsonb_build_object('durum','uygulandi','tur','basit_yazim_hatasi',
    'alanlar', v_alanlar, 'run_id', v_run.id);
END;
$fn$;

REVOKE ALL ON FUNCTION public.bulk_gate_otomatik_duzeltme(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bulk_gate_otomatik_duzeltme(uuid, text)
  TO service_role;

COMMIT;
SELECT '193 uygulandi' AS sonuc;
