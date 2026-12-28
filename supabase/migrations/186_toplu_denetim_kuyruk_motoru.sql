-- ============================================================
-- 186 — TOPLU DENETİM KUYRUK MOTORU (sunucu tarafı otomatik gruplama)
-- ============================================================
-- AMAÇ (operatör talimatı 2026-12-12):
--   * Operatör 5.000 seçim sınırıyla boğuşmadan "filtrelenenlerin tümünü"
--     tek komutla denetime/kasaya/düzeltmeye gönderebilsin.
--   * Sistem işi sunucu tarafında ≤300 adaylık gruplara bölsün, sırayla
--     işlesin, kota dolunca bekleyip kaldığı yerden devam etsin.
--   * Tarayıcı kapansa bile iş devam etsin; sayfa yenilenince ilerleme
--     geri gelsin (durum DB'de).
--   * Gerçek ve test (qa_fixture) kuyrukları birbirinden ayrılsın; gerçek
--     kuyruk operatör Başlat/Devam Et komutu olmadan işlenmesin.
--
-- YÜRÜTME: yalnız QA akrev yığınına uygulanır.
-- ============================================================

BEGIN;

-- ------------------------------------------------------------
-- 1) KÜRESEL KUYRUK DURUMU (gercek / test)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_toplu_denetim_kuyruk_durumu (
  kuyruk         text PRIMARY KEY CHECK (kuyruk IN ('gercek', 'test')),
  durum          text NOT NULL DEFAULT 'duraklatildi'
                 CHECK (durum IN ('calisiyor', 'duraklatildi')),
  gerekce        text,
  guncelleyen    uuid,
  guncellendi_at timestamptz NOT NULL DEFAULT now()
);

-- Güvenli varsayılan: gerçek kuyruk operatör komutunu bekler;
-- test kuyruğu QA doğrulaması için açıktır.
INSERT INTO public.admin_toplu_denetim_kuyruk_durumu (kuyruk, durum, gerekce)
VALUES
  ('gercek', 'duraklatildi',
   'Operatör panelden Başlat/Devam Et demeden gerçek kuyruk işlenmez (186).'),
  ('test', 'calisiyor',
   'QA test kuyruğu doğrudan işlenebilir (qa_fixture paketler).')
ON CONFLICT (kuyruk) DO NOTHING;

REVOKE ALL ON public.admin_toplu_denetim_kuyruk_durumu
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.admin_toplu_denetim_kuyruk_durumu
  TO service_role;

-- Kuyruk durumu okuma (panel) --------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_toplu_denetim_kuyruklari()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_uid uuid;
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
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'kuyruk', kuyruk, 'durum', durum, 'gerekce', gerekce,
             'guncellendi_at', guncellendi_at) ORDER BY kuyruk)
      FROM public.admin_toplu_denetim_kuyruk_durumu
  ), '[]'::jsonb);
END;
$fn$;

REVOKE ALL ON FUNCTION public.admin_toplu_denetim_kuyruklari()
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_toplu_denetim_kuyruklari()
  TO authenticated, service_role;

-- Kuyruk aç/kapa (operatör: Denetimi Başlat / Duraklat / Devam Et) --------
CREATE OR REPLACE FUNCTION public.admin_toplu_denetim_kuyruk_ayarla(
  p_kuyruk text,
  p_durum text,
  p_gerekce text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_uid uuid;
  v_row public.admin_toplu_denetim_kuyruk_durumu%rowtype;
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

  IF p_kuyruk NOT IN ('gercek', 'test') THEN
    RAISE EXCEPTION 'Gecersiz kuyruk: %', p_kuyruk USING ERRCODE = '22023';
  END IF;
  IF p_durum NOT IN ('calisiyor', 'duraklatildi') THEN
    RAISE EXCEPTION 'Gecersiz durum: %', p_durum USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.admin_toplu_denetim_kuyruk_durumu
    (kuyruk, durum, gerekce, guncelleyen, guncellendi_at)
  VALUES (p_kuyruk, p_durum, p_gerekce, v_uid, now())
  ON CONFLICT (kuyruk) DO UPDATE
    SET durum = EXCLUDED.durum,
        gerekce = coalesce(EXCLUDED.gerekce,
                           public.admin_toplu_denetim_kuyruk_durumu.gerekce),
        guncelleyen = coalesce(EXCLUDED.guncelleyen,
                               public.admin_toplu_denetim_kuyruk_durumu.guncelleyen),
        guncellendi_at = now()
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'kuyruk', v_row.kuyruk, 'durum', v_row.durum,
    'gerekce', v_row.gerekce, 'guncellendi_at', v_row.guncellendi_at);
END;
$fn$;

REVOKE ALL ON FUNCTION public.admin_toplu_denetim_kuyruk_ayarla(text, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_toplu_denetim_kuyruk_ayarla(text, text, text)
  TO authenticated, service_role;

-- ------------------------------------------------------------
-- 2) İŞ KUYRUĞU (sunucu tarafı otomatik gruplama)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_toplu_denetim_isleri (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tur             text NOT NULL CHECK (tur IN ('denetim', 'kasa', 'duzeltme')),
  grup            text NOT NULL CHECK (grup IN
                    ('waiting', 'ready_for_approval', 'needs_fix')),
  kuyruk          text NOT NULL DEFAULT 'gercek' CHECK (kuyruk IN ('gercek', 'test')),
  model           text NOT NULL DEFAULT 'opencode-go/glm-5.3-flash',
  filtreler       jsonb NOT NULL DEFAULT '{}'::jsonb,
  durum           text NOT NULL DEFAULT 'sirada' CHECK (durum IN
                    ('sirada', 'calisiyor', 'kota_bekliyor', 'duraklatildi',
                     'tamamlandi', 'durduruldu')),
  grup_buyuklugu  integer NOT NULL DEFAULT 300
                  CHECK (grup_buyuklugu BETWEEN 1 AND 300),
  toplam          integer NOT NULL DEFAULT 0,
  islenen         integer NOT NULL DEFAULT 0,
  atlanan         integer NOT NULL DEFAULT 0,
  hata            integer NOT NULL DEFAULT 0,
  ek_sayilar      jsonb NOT NULL DEFAULT '{}'::jsonb,
  kota_mesaji     text,
  devam_at        timestamptz,
  duzeltme_notu   text,
  son_mesaj       text,
  olusturan       uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  baslangic_at    timestamptz,
  bitis_at        timestamptz
);
CREATE INDEX IF NOT EXISTS admin_toplu_denetim_isleri_acik_idx
  ON public.admin_toplu_denetim_isleri (durum, created_at);

CREATE TABLE IF NOT EXISTS public.admin_toplu_denetim_isi_kalemleri (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id              uuid NOT NULL REFERENCES public.admin_toplu_denetim_isleri(id)
                      ON DELETE CASCADE,
  staging_question_id uuid NOT NULL,
  batch_id            uuid,
  aday_kodu           text,
  sira                integer NOT NULL,
  durum               text NOT NULL DEFAULT 'bekliyor' CHECK (durum IN
                        ('bekliyor', 'isleniyor', 'islenen', 'atlandi', 'hata')),
  deneme              integer NOT NULL DEFAULT 0,
  detay               text,
  lease_expires_at    timestamptz,
  islendigi_at        timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, staging_question_id)
);
CREATE INDEX IF NOT EXISTS admin_toplu_denetim_kalemleri_is_idx
  ON public.admin_toplu_denetim_isi_kalemleri (job_id, durum, sira);

REVOKE ALL ON public.admin_toplu_denetim_isleri,
              public.admin_toplu_denetim_isi_kalemleri
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.admin_toplu_denetim_isleri,
              public.admin_toplu_denetim_isi_kalemleri
  TO service_role;

-- İş özeti (panel) — en son işler + kalem dağılımı -------------------------
CREATE OR REPLACE FUNCTION public.admin_toplu_denetim_is_ozeti(
  p_job_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '15s'
AS $fn$
DECLARE
  v_uid uuid;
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

  IF p_job_id IS NOT NULL THEN
    RETURN coalesce((
      SELECT jsonb_build_object(
        'is', to_jsonb(j),
        'kalem_dagilimi', coalesce((
          SELECT jsonb_object_agg(k.durum, k.s) FROM (
            SELECT durum, count(*) AS s
              FROM public.admin_toplu_denetim_isi_kalemleri
             WHERE job_id = j.id GROUP BY durum
          ) k
        ), '{}'::jsonb),
        'hatalar', coalesce((
          SELECT jsonb_agg(x) FROM (
            SELECT jsonb_build_object('aday', k.aday_kodu, 'detay', k.detay) AS x
              FROM public.admin_toplu_denetim_isi_kalemleri k
             WHERE k.job_id = j.id AND k.durum = 'hata'
             ORDER BY k.sira LIMIT 20
          ) x
        ), '[]'::jsonb))
      FROM public.admin_toplu_denetim_isleri j
     WHERE j.id = p_job_id), '{}'::jsonb);
  END IF;

  -- Her tür için en son iş (aktif veya son tamamlanan).
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'is', to_jsonb(j),
             'kalem_dagilimi', coalesce((
               SELECT jsonb_object_agg(k.durum, k.s) FROM (
                 SELECT durum, count(*) AS s
                   FROM public.admin_toplu_denetim_isi_kalemleri
                  WHERE job_id = j.id GROUP BY durum
               ) k
             ), '{}'::jsonb)
           ))
      FROM (
        SELECT DISTINCT ON (tur) *
          FROM public.admin_toplu_denetim_isleri
         ORDER BY tur,
                  (durum IN ('sirada', 'calisiyor', 'kota_bekliyor',
                             'duraklatildi')) DESC,
                  created_at DESC
      ) j), '[]'::jsonb);
END;
$fn$;

REVOKE ALL ON FUNCTION public.admin_toplu_denetim_is_ozeti(uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_toplu_denetim_is_ozeti(uuid)
  TO authenticated, service_role;

-- ------------------------------------------------------------
-- 3) İŞ AÇMA — 184 üzerinden sayfalı hedef küme toplama
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_toplu_denetim_isi_ac(
  p_tur text,
  p_subject_id uuid,
  p_grades smallint[] DEFAULT NULL,
  p_topic_id uuid DEFAULT NULL,
  p_topic_ids uuid[] DEFAULT NULL,
  p_subtopic_id uuid DEFAULT NULL,
  p_difficulty text DEFAULT NULL,
  p_target_vault_id uuid DEFAULT NULL,
  p_staging_ids uuid[] DEFAULT NULL,
  p_include_test boolean DEFAULT false,
  p_not text DEFAULT NULL,
  p_olusturan uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '60s'
AS $fn$
DECLARE
  v_uid uuid;
  v_yapan uuid;
  v_grup text;
  v_kuyruk text;
  v_job_id uuid;
  v_mevcut uuid;
  v_filtreler jsonb;
  v_sayfa jsonb;
  v_toplam integer := 0;
  v_offset integer := 0;
  v_satirlar jsonb;
  v_sira integer := 0;
  v_bicim integer := 0;
  v_kuyrukta integer := 0;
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

  IF p_tur = 'denetim'       THEN v_grup := 'waiting';
  ELSIF p_tur = 'kasa'       THEN v_grup := 'ready_for_approval';
  ELSIF p_tur = 'duzeltme'   THEN v_grup := 'needs_fix';
  ELSE RAISE EXCEPTION 'Gecersiz is turu: %', p_tur USING ERRCODE = '22023';
  END IF;

  v_yapan := coalesce(p_olusturan, v_uid);
  IF v_yapan IS NULL THEN
    RAISE EXCEPTION 'Kimlik gerekli: is kaydi olusturan ile baglanmalidir.'
      USING ERRCODE = '22023';
  END IF;

  v_kuyruk := CASE WHEN p_include_test THEN 'test' ELSE 'gercek' END;

  v_filtreler := jsonb_build_object(
    'subject_id', p_subject_id,
    'grades', p_grades,
    'topic_id', p_topic_id,
    'topic_ids', p_topic_ids,
    'subtopic_id', p_subtopic_id,
    'difficulty', p_difficulty,
    'target_vault_id', p_target_vault_id,
    'staging_ids', CASE WHEN p_staging_ids IS NULL THEN NULL
                        ELSE jsonb_build_array(jsonb_array_length(
                          to_jsonb(p_staging_ids))) END,
    'include_test', p_include_test
  );

  -- Mükerrer koruması: aynı türde açık iş varsa yenisi açılmaz.
  SELECT id INTO v_mevcut
    FROM public.admin_toplu_denetim_isleri
   WHERE tur = p_tur AND kuyruk = v_kuyruk
     AND durum IN ('sirada', 'calisiyor', 'kota_bekliyor', 'duraklatildi')
   ORDER BY created_at DESC
   LIMIT 1;
  IF v_mevcut IS NOT NULL THEN
    RETURN jsonb_build_object('job_id', v_mevcut, 'mevcut', true,
      'durum', (SELECT durum FROM public.admin_toplu_denetim_isleri
                 WHERE id = v_mevcut));
  END IF;

  INSERT INTO public.admin_toplu_denetim_isleri
    (tur, grup, kuyruk, filtreler, durum, duzeltme_notu, olusturan)
  VALUES
    (p_tur, v_grup, v_kuyruk, v_filtreler, 'sirada',
     nullif(btrim(coalesce(p_not, '')), ''), v_yapan)
  RETURNING id INTO v_job_id;

  -- Hedef kümeyi 184'ten sayfa sayfa topla (sınıflandırma 184 ile BİREBİR
  -- aynı; tek kaynak sürüklenmesi olmaz).
  LOOP
    v_sayfa := public.admin_toplu_denetim_adaylari(
      p_subject_id, p_grades, p_topic_id, v_grup, p_staging_ids,
      v_offset, 200,
      p_topic_ids, p_subtopic_id, p_difficulty, p_target_vault_id,
      p_include_test);
    v_toplam := coalesce((v_sayfa ->> 'toplam')::integer, 0);
    v_satirlar := coalesce(v_sayfa -> 'satirlar', '[]'::jsonb);
    EXIT WHEN jsonb_array_length(v_satirlar) = 0;

    INSERT INTO public.admin_toplu_denetim_isi_kalemleri
      (job_id, staging_question_id, batch_id, aday_kodu, sira)
    SELECT v_job_id,
           (e.value ->> 'staging_id')::uuid,
           NULLIF(e.value ->> 'batch_id', '')::uuid,
           e.value ->> 'aday_kodu',
           v_sira + e.ordinality
      FROM jsonb_array_elements(v_satirlar)
           WITH ORDINALITY AS e(value, ordinality)
    ON CONFLICT (job_id, staging_question_id) DO NOTHING;

    v_sira := v_sira + jsonb_array_length(v_satirlar);
    v_offset := v_offset + 200;
    EXIT WHEN v_offset >= v_toplam;
  END LOOP;

  -- Denetim işi: zaten kuyrukta/işlenen adaylar tekrar planlanmaz.
  IF p_tur = 'denetim' THEN
    UPDATE public.admin_toplu_denetim_isi_kalemleri k
       SET durum = 'atlandi', detay = 'zaten_kuyrukta'
      FROM public.admin_bulk_gate_tasks t
     WHERE k.job_id = v_job_id AND k.durum = 'bekliyor'
       AND t.staging_question_id = k.staging_question_id
       AND t.status IN ('pending', 'running');
    GET DIAGNOSTICS v_kuyrukta = ROW_COUNT;

    -- §9 programatik biçim ön kontrolü: model harcamadan eleme (§6
    -- "boş/yetersiz soru kökü"). Model sonucU DÜŞÜRÜLMEZ; aday listede
    -- raporlanır.
    UPDATE public.admin_toplu_denetim_isi_kalemleri k
       SET durum = 'atlandi', detay = b.sebep
      FROM (
        SELECT k2.id,
               CASE
                 WHEN coalesce(btrim(s.question_text), '') = ''
                   OR length(btrim(s.question_text)) < 15
                   THEN 'bicim_bozuk:soru_koku_bos_veya_cok_kisa'
                 WHEN coalesce(btrim(s.option_a), '') = ''
                   OR coalesce(btrim(s.option_b), '') = ''
                   OR coalesce(btrim(s.option_c), '') = ''
                   OR coalesce(btrim(s.option_d), '') = ''
                   THEN 'bicim_bozuk:siklar_eksik'
                 WHEN NULLIF(btrim(coalesce(s.proposed_correct_answer, '')), '')
                        IS NULL
                   THEN 'bicim_bozuk:cevap_anahtari_yok'
                 WHEN upper(btrim(s.proposed_correct_answer))
                        NOT IN ('A', 'B', 'C', 'D', 'E')
                   THEN 'bicim_bozuk:cevap_anahtari_gecersiz'
               END AS sebep
          FROM public.admin_toplu_denetim_isi_kalemleri k2
          JOIN public.ai_question_staging s ON s.id = k2.staging_question_id
         WHERE k2.job_id = v_job_id AND k2.durum = 'bekliyor'
      ) b
     WHERE k.id = b.id AND b.sebep IS NOT NULL;
    GET DIAGNOSTICS v_bicim = ROW_COUNT;
  END IF;

  -- p_include_test=true => TEST KUYRUĞU MODU: iş yalnız qa_fixture
  -- paketlere dokunur; gerçek adaylar test işine karışmaz. (Operatörün
  -- normal akışı p_include_test=false ile yalnız gerçek adayları görür.)
  IF p_include_test THEN
    DELETE FROM public.admin_toplu_denetim_isi_kalemleri k
      USING public.candidate_question_batches b
     WHERE k.job_id = v_job_id AND b.id = k.batch_id
       AND coalesce(b.metadata ->> 'qa_fixture', '') <> 'true';
  END IF;

  UPDATE public.admin_toplu_denetim_isleri
     SET toplam = (SELECT count(*)
                     FROM public.admin_toplu_denetim_isi_kalemleri
                    WHERE job_id = v_job_id),
         atlanan = (SELECT count(*)
                     FROM public.admin_toplu_denetim_isi_kalemleri
                    WHERE job_id = v_job_id AND durum = 'atlandi'),
         ek_sayilar = jsonb_build_object(
           'kuyrukta_atlandi', v_kuyrukta, 'bicim_atlandi', v_bicim)
   WHERE id = v_job_id;

  RETURN jsonb_build_object(
    'job_id', v_job_id, 'mevcut', false,
    'toplam', (SELECT count(*) FROM public.admin_toplu_denetim_isi_kalemleri
                WHERE job_id = v_job_id),
    'kuyrukta_atlandi', v_kuyrukta, 'bicim_atlandi', v_bicim,
    'kuyruk', v_kuyruk, 'durum', 'sirada');
END;
$fn$;

REVOKE ALL ON FUNCTION public.admin_toplu_denetim_isi_ac(
  text, uuid, smallint[], uuid, uuid[], uuid, text, uuid, uuid[], boolean,
  text, uuid
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_toplu_denetim_isi_ac(
  text, uuid, smallint[], uuid, uuid[], uuid, text, uuid, uuid[], boolean,
  text, uuid
) TO authenticated, service_role;

-- ------------------------------------------------------------
-- 4) İŞ DURUM KONTROLÜ (Duraklat / Devam Et / Durdur)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_toplu_denetim_isi_durum(
  p_job_id uuid,
  p_aksiyon text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_uid uuid;
  v_is public.admin_toplu_denetim_isleri%rowtype;
  v_yeni text;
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

  SELECT * INTO v_is
    FROM public.admin_toplu_denetim_isleri
   WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'is_bulunamadi' USING ERRCODE = 'P0001';
  END IF;
  IF v_is.durum IN ('tamamlandi', 'durduruldu') THEN
    RAISE EXCEPTION 'is_zaten_kapanmis' USING ERRCODE = 'P0001';
  END IF;

  IF p_aksiyon = 'duraklat'     THEN v_yeni := 'duraklatildi';
  ELSIF p_aksiyon = 'devam'     THEN v_yeni := 'sirada';
  ELSIF p_aksiyon = 'durdur'    THEN v_yeni := 'durduruldu';
  ELSE RAISE EXCEPTION 'gecersiz_aksiyon' USING ERRCODE = '22023';
  END IF;

  UPDATE public.admin_toplu_denetim_isleri
     SET durum = v_yeni,
         devam_at = NULL,
         kota_mesaji = NULL,
         bitis_at = CASE WHEN v_yeni = 'durduruldu' THEN now() END,
         son_mesaj = CASE WHEN p_aksiyon = 'durdur'
                          THEN 'Operatör islemi durdurdu.' ELSE son_mesaj END
   WHERE id = p_job_id;

  IF v_yeni = 'durduruldu' THEN
    UPDATE public.admin_toplu_denetim_isi_kalemleri
       SET durum = 'atlandi', detay = 'is_durduruldu', lease_expires_at = NULL
     WHERE job_id = p_job_id AND durum IN ('bekliyor', 'isleniyor');
  END IF;

  RETURN jsonb_build_object('job_id', p_job_id, 'durum', v_yeni);
END;
$fn$;

REVOKE ALL ON FUNCTION public.admin_toplu_denetim_isi_durum(uuid, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_toplu_denetim_isi_durum(uuid, text)
  TO authenticated, service_role;

-- ------------------------------------------------------------
-- 5) TICK MOTORU — tek adımda bir iş grubu (≤300 aday)
--    denetim: SQL içinde işlenir (start_bulk_gate_control).
--    kasa/duzeltme: kalemler kilitlenip TS motoruna teslim edilir.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_toplu_denetim_isi_tick(
  p_worker_id text,
  p_group_size integer DEFAULT 300
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '120s'
AS $fn$
DECLARE
  v_is public.admin_toplu_denetim_isleri%rowtype;
  v_item_ids bigint[];
  v_staging uuid[];
  v_batch uuid[];
  v_chunk uuid[];
  v_batch_loop uuid;
  v_res jsonb;
  v_eski_claims text;
  v_created integer := 0;
  v_grup_adet integer;
  v_skipped uuid[];
  v_hata_adi integer;
  v_atla_adi integer;
  v_is_adi integer;
  v_islenen integer := 0;
  v_atlanan integer := 0;
  v_hata integer := 0;
  v_kota_flag boolean := false;
  v_err record;
  v_kalan integer;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required.';
  END IF;

  p_group_size := least(greatest(coalesce(p_group_size, 300), 1), 300);

  -- Süresi dolmuş kalem lease'leri: deneme hakkı varsa geri açılır.
  UPDATE public.admin_toplu_denetim_isi_kalemleri
     SET durum = CASE WHEN deneme + 1 >= 3 THEN 'hata' ELSE 'bekliyor' END,
         deneme = deneme + 1,
         detay = CASE WHEN deneme + 1 >= 3
                      THEN 'motor_lease_asimi_deneme_tukendi' ELSE detay END,
         lease_expires_at = NULL
   WHERE durum = 'isleniyor'
     AND lease_expires_at IS NOT NULL
     AND lease_expires_at < now();

  -- İşlenebilir işi kilitle (kuyruğu açık olanlardan en eskisi).
  SELECT j.* INTO v_is
    FROM public.admin_toplu_denetim_isleri j
   WHERE (j.durum IN ('sirada', 'calisiyor')
          OR (j.durum = 'kota_bekliyor'
              AND coalesce(j.devam_at, now()) <= now()))
     AND EXISTS (
       SELECT 1 FROM public.admin_toplu_denetim_kuyruk_durumu q
        WHERE q.kuyruk = j.kuyruk AND q.durum = 'calisiyor')
   ORDER BY j.created_at ASC
   FOR UPDATE OF j SKIP LOCKED
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('is_gorevi', NULL);
  END IF;

  UPDATE public.admin_toplu_denetim_isleri
     SET durum = 'calisiyor',
         baslangic_at = coalesce(baslangic_at, now()),
         kota_mesaji = NULL
   WHERE id = v_is.id;

  -- Sıradaki grubu topla.
  SELECT coalesce(array_agg(q.id), '{}'),
         coalesce(array_agg(q.staging_question_id), '{}'),
         coalesce(array_agg(q.batch_id), '{}')
    INTO v_item_ids, v_staging, v_batch
    FROM (
      SELECT k.id, k.staging_question_id, k.batch_id
        FROM public.admin_toplu_denetim_isi_kalemleri k
       WHERE k.job_id = v_is.id AND k.durum = 'bekliyor'
       ORDER BY k.sira
       LIMIT p_group_size
       FOR UPDATE OF k SKIP LOCKED
    ) q;

  v_grup_adet := coalesce(array_length(v_item_ids, 1), 0);

  IF v_grup_adet = 0 THEN
    -- Rapor bekleyen (isleniyor) kalem varsa iş BİTMEMİŞTİR; lease/devam
    -- mekanizması onu geri getirecek. Yalnız hepsi sonlanmışsa tamamla.
    IF NOT EXISTS (
      SELECT 1 FROM public.admin_toplu_denetim_isi_kalemleri
       WHERE job_id = v_is.id AND durum = 'isleniyor'
    ) THEN
      UPDATE public.admin_toplu_denetim_isleri
         SET durum = 'tamamlandi', bitis_at = now(), son_mesaj = 'Is tamamlandi.'
       WHERE id = v_is.id;
      RETURN jsonb_build_object('is_gorevi', 'tamamlandi', 'is_id', v_is.id);
    END IF;
    RETURN jsonb_build_object('is_gorevi', NULL);
  END IF;

  UPDATE public.admin_toplu_denetim_isi_kalemleri
     SET durum = 'isleniyor',
         lease_expires_at = now() + interval '30 minutes'
   WHERE id = ANY (v_item_ids);

  -- ----------------------------------------------------------
  -- kasa / duzeltme: kalemler TS motoruna teslim edilir.
  -- ----------------------------------------------------------
  IF v_is.tur <> 'denetim' THEN
    RETURN jsonb_build_object(
      'is_gorevi', 'ts_motoru',
      'is', to_jsonb(v_is),
      'kalemler', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'item_id', k.id,
                 'staging_question_id', k.staging_question_id,
                 'batch_id', k.batch_id,
                 'aday_kodu', k.aday_kodu) ORDER BY k.sira)
          FROM public.admin_toplu_denetim_isi_kalemleri k
         WHERE k.id = ANY (v_item_ids)), '[]'::jsonb));
  END IF;

  -- ----------------------------------------------------------
  -- denetim: parti parti start_bulk_gate_control (≤300 aday/grup).
  -- run.created_by NOT NULL oldugu için claims impersonasyonu kurulur.
  -- ----------------------------------------------------------
  v_eski_claims := current_setting('request.jwt.claims', true);

  FOR v_batch_loop IN
    SELECT DISTINCT b FROM unnest(v_batch) AS b
  LOOP
    v_hata_adi := 0;
    v_atla_adi := 0;
    v_is_adi := 0;

    SELECT coalesce(array_agg(v_staging[i] ORDER BY i), '{}')
      INTO v_chunk
      FROM generate_subscripts(v_batch, 1) AS i
     WHERE v_batch[i] = v_batch_loop;

    PERFORM set_config('request.jwt.claims',
      json_build_object('role', 'service_role', 'sub', v_is.olusturan::text)::text,
      true);

    BEGIN
      v_res := public.start_bulk_gate_control(
        v_batch_loop, 'selection', v_chunk,
        ARRAY['answer', 'curriculum', 'quality'], NULL, v_is.model);
    EXCEPTION WHEN OTHERS THEN
      v_res := jsonb_build_object('errors', jsonb_build_array(
        jsonb_build_object('error_code', 'start_hatasi',
                           'error_message', SQLERRM)));
    END;

    PERFORM set_config('request.jwt.claims',
                       coalesce(v_eski_claims, ''), true);

    v_created := v_created + coalesce((v_res ->> 'created_task_count')::integer, 0);

    -- Atlananlar (mükerrer/tamamlanmış) — idempotent geri bildirim.
    v_skipped := coalesce((
      SELECT array_agg(DISTINCT (e ->> 'staging_question_id')::uuid)
        FROM jsonb_array_elements(coalesce(v_res -> 'skipped', '[]'::jsonb)) e
       WHERE e ? 'staging_question_id'), '{}');
    IF array_length(v_skipped, 1) > 0 THEN
      UPDATE public.admin_toplu_denetim_isi_kalemleri
         SET durum = 'atlandi', detay = 'mukerrer_veya_tamamlanmis',
             lease_expires_at = NULL, islendigi_at = now()
       WHERE id = ANY (v_item_ids) AND durum = 'isleniyor'
         AND staging_question_id = ANY (v_skipped);
      GET DIAGNOSTICS v_atla_adi = ROW_COUNT;
    END IF;

    -- Kalıcı hatalar: aday bazında gerekçesiyle işaretlenir.
    FOR v_err IN
      SELECT value AS e FROM jsonb_array_elements(coalesce(v_res -> 'errors', '[]'::jsonb))
    LOOP
      IF v_err.e ? 'staging_question_id' THEN
        UPDATE public.admin_toplu_denetim_isi_kalemleri
           SET durum = 'hata',
               detay = left(coalesce(v_err.e ->> 'error_code', 'hata') || ': '
                            || coalesce(v_err.e ->> 'error_message', ''), 500),
               lease_expires_at = NULL, islendigi_at = now()
         WHERE id = ANY (v_item_ids) AND durum = 'isleniyor'
           AND staging_question_id = (v_err.e ->> 'staging_question_id')::uuid;
        IF FOUND THEN
          v_hata_adi := v_hata_adi + 1;
        END IF;
      END IF;
    END LOOP;

    -- Kalan kalemler: görev açılmış (veya kapı zaten mevcut) => işlenen.
    UPDATE public.admin_toplu_denetim_isi_kalemleri
       SET durum = 'islenen', lease_expires_at = NULL, islendigi_at = now(),
           detay = CASE WHEN coalesce((v_res ->> 'created_task_count')::integer, 0) > 0
                        THEN 'gorev_acildi' ELSE 'kapilar_zaten_mevcut' END
     WHERE id = ANY (v_item_ids) AND durum = 'isleniyor'
       AND staging_question_id = ANY (v_chunk);
    GET DIAGNOSTICS v_is_adi = ROW_COUNT;
    v_islenen := v_islenen + v_is_adi;
    v_atlanan := v_atlanan + v_atla_adi;
    v_hata := v_hata + v_hata_adi;

    -- Kota/teknik bekleme tespiti: iş 5 dk bekleyip kaldığı yerden devam eder.
    -- Yalnız HATA girdilerinin metni denenir; ham jsonb taraması UUID içindeki
    -- "429" gibi dizilerde yanlış pozitif üretirdi.
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(coalesce(v_res -> 'errors', '[]'::jsonb)) e
       WHERE coalesce(e ->> 'error_code', '') || ' '
             || coalesce(e ->> 'error_message', '')
             ~* '(quota|rate.?limit|too many requests|http 429)'
    ) THEN
      v_kota_flag := true;
      UPDATE public.admin_toplu_denetim_isleri
         SET durum = 'kota_bekliyor',
             devam_at = now() + interval '5 minutes',
             kota_mesaji = left('Kota/limit algilandi; 5 dk bekleniyor.', 500)
       WHERE id = v_is.id;
      EXIT;
    END IF;
  END LOOP;

  UPDATE public.admin_toplu_denetim_isleri
     SET islenen = islenen + v_islenen,
         atlanan = atlanan + v_atlanan,
         hata = hata + v_hata,
         ek_sayilar = jsonb_set(
           ek_sayilar, '{acilan_gorev}',
           to_jsonb(coalesce((ek_sayilar ->> 'acilan_gorev')::integer, 0)
                    + v_created), true),
         son_mesaj = 'Son grup islendi: ' || v_grup_adet || ' aday.'
   WHERE id = v_is.id;

  -- Grup bitti; başka bekleyen yoksa işi kapat.
  SELECT count(*) INTO v_kalan
    FROM public.admin_toplu_denetim_isi_kalemleri
   WHERE job_id = v_is.id AND durum IN ('bekliyor', 'isleniyor');
  IF v_kalan = 0 AND NOT v_kota_flag THEN
    UPDATE public.admin_toplu_denetim_isleri
       SET durum = 'tamamlandi', bitis_at = now(),
           son_mesaj = 'Is tamamlandi (' || v_is.toplam || ' aday).'
     WHERE id = v_is.id;
  END IF;

  RETURN jsonb_build_object(
    'is_gorevi', 'denetim', 'is_id', v_is.id,
    'grup_adayi', v_grup_adet, 'acilan_gorev', v_created);
END;
$fn$;

REVOKE ALL ON FUNCTION public.admin_toplu_denetim_isi_tick(text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_toplu_denetim_isi_tick(text, integer)
  TO service_role;

-- ------------------------------------------------------------
-- 6) TS MOTORU SONUÇ RAPORU (kasa / duzeltme kalemleri)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_toplu_denetim_kalemleri_sonuclar(
  p_job_id uuid,
  p_sonuclar jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '30s'
AS $fn$
DECLARE
  v_satir record;
  v_islenen integer := 0;
  v_atlanan integer := 0;
  v_hata integer := 0;
  v_kota boolean := false;
  v_kota_mesaj text;
  v_sayac_toplam jsonb;
  v_kalan integer;
  v_durum text;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required.';
  END IF;

  PERFORM 1 FROM public.admin_toplu_denetim_isleri WHERE id = p_job_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'is_bulunamadi' USING ERRCODE = 'P0001';
  END IF;

  FOR v_satir IN
    SELECT value AS s FROM jsonb_array_elements(coalesce(p_sonuclar, '[]'::jsonb))
  LOOP
    IF (v_satir.s ->> 'sonuc') = 'kota' THEN
      v_kota := true;
      v_kota_mesaj := left(coalesce(v_satir.s ->> 'detay', 'kota'), 500);
    END IF;

    UPDATE public.admin_toplu_denetim_isi_kalemleri k
       SET durum = CASE v_satir.s ->> 'sonuc'
                       WHEN 'islenen' THEN 'islenen'
                       WHEN 'atlandi' THEN 'atlandi'
                       WHEN 'kota'    THEN 'bekliyor'
                       ELSE 'hata'
                     END,
           detay = left(coalesce(v_satir.s ->> 'detay', ''), 500),
           lease_expires_at = NULL,
           islendigi_at = CASE WHEN v_satir.s ->> 'sonuc' = 'kota'
                               THEN NULL ELSE now() END
      FROM (SELECT (v_satir.s ->> 'item_id')::bigint AS id) q
     WHERE k.id = q.id AND k.job_id = p_job_id AND k.durum = 'isleniyor';

    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    IF v_satir.s ->> 'sonuc' = 'islenen' THEN v_islenen := v_islenen + 1;
    ELSIF v_satir.s ->> 'sonuc' = 'atlandi' THEN v_atlanan := v_atlanan + 1;
    ELSIF v_satir.s ->> 'sonuc' = 'kota' THEN v_atlanan := v_atlanan;
    ELSE v_hata := v_hata + 1;
    END IF;
  END LOOP;

  -- Ek sayaclar: kasa_yerlesen, kayit_acilan, ogretmene_iletildi ... toplanir.
  -- (iç içe aggregate olmaz: önce GROUP BY ile topla, sonra jsonb_object_agg.)
  SELECT coalesce(jsonb_object_agg(x.key, x.t::bigint::int), '{}'::jsonb)
    INTO v_sayac_toplam
    FROM (
      SELECT kv.key AS key, sum((kv.value #>> '{}')::numeric) AS t
        FROM jsonb_array_elements(coalesce(p_sonuclar, '[]'::jsonb)) s,
             jsonb_each(coalesce(s -> 'sayac', '{}'::jsonb)) kv
       WHERE jsonb_typeof(coalesce(s -> 'sayac', '{}'::jsonb)) = 'object'
         AND jsonb_typeof(kv.value) = 'number'
       GROUP BY kv.key
    ) x;

  UPDATE public.admin_toplu_denetim_isleri j
     SET islenen = j.islenen + v_islenen,
         atlanan = j.atlanan + v_atlanan,
         hata = j.hata + v_hata,
         ek_sayilar = coalesce((
           SELECT jsonb_object_agg(z.k, z.t::bigint::int)
             FROM (
               SELECT coalesce(o.key, n.key) AS k,
                      coalesce((o.value #>> '{}')::numeric, 0)
                        + coalesce((n.value #>> '{}')::numeric, 0) AS t
                 FROM jsonb_each(j.ek_sayilar) o
                 FULL OUTER JOIN jsonb_each(v_sayac_toplam) n
                   ON o.key = n.key
             ) z
         ), j.ek_sayilar),
         durum = CASE WHEN v_kota THEN 'kota_bekliyor' ELSE j.durum END,
         devam_at = CASE WHEN v_kota
                         THEN now() + interval '5 minutes' ELSE j.devam_at END,
         kota_mesaji = CASE WHEN v_kota THEN v_kota_mesaj ELSE j.kota_mesaji END
   WHERE j.id = p_job_id;

  SELECT count(*) INTO v_kalan
    FROM public.admin_toplu_denetim_isi_kalemleri
   WHERE job_id = p_job_id AND durum IN ('bekliyor', 'isleniyor');
  IF v_kalan = 0 THEN
    UPDATE public.admin_toplu_denetim_isleri
       SET durum = 'tamamlandi', bitis_at = now(),
           son_mesaj = 'Is tamamlandi.'
     WHERE id = p_job_id AND durum <> 'durduruldu';
  END IF;

  SELECT durum INTO v_durum FROM public.admin_toplu_denetim_isleri
   WHERE id = p_job_id;
  RETURN jsonb_build_object('job_id', p_job_id, 'durum', v_durum,
    'islenen', v_islenen, 'atlanan', v_atlanan, 'hata', v_hata);
END;
$fn$;

REVOKE ALL ON FUNCTION public.admin_toplu_denetim_kalemleri_sonuclar(uuid, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_toplu_denetim_kalemleri_sonuclar(uuid, jsonb)
  TO service_role;

-- ------------------------------------------------------------
-- 7) ÇALIŞAN SAĞLIĞI (worker + iş motoru kalp atışı, panel göstergesi)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_toplu_denetim_worker_saglik (
  worker_id      text PRIMARY KEY,
  tur            text NOT NULL CHECK (tur IN ('gate-islemci', 'is-motoru')),
  kuyruk         text,
  model          text,
  durum          text NOT NULL DEFAULT 'calisiyor',
  islenen        bigint NOT NULL DEFAULT 0,
  token_girdi    bigint NOT NULL DEFAULT 0,
  token_cikti    bigint NOT NULL DEFAULT 0,
  son_mesaj      text,
  guncellendi_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON public.admin_toplu_denetim_worker_saglik
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.admin_toplu_denetim_worker_saglik
  TO service_role;

CREATE OR REPLACE FUNCTION public.admin_toplu_denetim_worker_kalp(
  p_worker_id text,
  p_tur text,
  p_kuyruk text DEFAULT NULL,
  p_model text DEFAULT NULL,
  p_durum text DEFAULT 'calisiyor',
  p_islenen bigint DEFAULT 0,
  p_token_girdi bigint DEFAULT 0,
  p_token_cikti bigint DEFAULT 0,
  p_mesaj text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '10s'
AS $fn$
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required.';
  END IF;
  INSERT INTO public.admin_toplu_denetim_worker_saglik
    (worker_id, tur, kuyruk, model, durum, islenen, token_girdi, token_cikti,
     son_mesaj, guncellendi_at)
  VALUES (p_worker_id, p_tur, p_kuyruk, p_model, p_durum,
          coalesce(p_islenen, 0), coalesce(p_token_girdi, 0),
          coalesce(p_token_cikti, 0), left(coalesce(p_mesaj, ''), 300), now())
  ON CONFLICT (worker_id) DO UPDATE
    SET tur = EXCLUDED.tur,
        kuyruk = coalesce(EXCLUDED.kuyruk,
                          public.admin_toplu_denetim_worker_saglik.kuyruk),
        model = coalesce(EXCLUDED.model,
                         public.admin_toplu_denetim_worker_saglik.model),
        durum = EXCLUDED.durum,
        islenen = EXCLUDED.islenen,
        token_girdi = EXCLUDED.token_girdi,
        token_cikti = EXCLUDED.token_cikti,
        son_mesaj = EXCLUDED.son_mesaj,
        guncellendi_at = now();
  RETURN jsonb_build_object('worker_id', p_worker_id, 'kayit', true);
END;
$fn$;

REVOKE ALL ON FUNCTION public.admin_toplu_denetim_worker_kalp(
  text, text, text, text, text, bigint, bigint, bigint, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_toplu_denetim_worker_kalp(
  text, text, text, text, text, bigint, bigint, bigint, text
) TO service_role;

-- ------------------------------------------------------------
-- 8) CANLI YÖNETİM PANELİ SAYAÇLARI (§8)
-- ------------------------------------------------------------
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
           AND c.status = 'answered')),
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

-- ------------------------------------------------------------
-- 9) PERFORMANS — private.bulk_gate_candidate_rows (133) set-tabanlı
--    yeniden yazım. Eski döngü aday başına jsonb biriktiriyordu
--    (v_items := v_items || ...) → O(n²); 5.001'lik pakette plan
--    ~200 sn sürüyordu. Çıktı şekli BİREBİR aynıdır (aynı anahtarlar,
--    aynı sıralama, aynı null davranışı); yalnız hesap biçimi küme
--    temelinedir. runs tablolarının hepsinde staging_question_id
--    UNIQUE olduğu için "en son run" = tek satır (düz LEFT JOIN).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.bulk_gate_candidate_rows(p_batch_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path = ''
 SET statement_timeout = '60s'
AS $fn2$
  SELECT coalesce(jsonb_agg(q.row_jsonb ORDER BY q.candidate_index), '[]'::jsonb)
  FROM (
    SELECT
      r.candidate_index,
      jsonb_build_object(
        'staging_question_id', r.staging_question_id,
        'candidate_position', r.candidate_index,
        'client_question_id', COALESCE(
          NULLIF(r.client_question_id, ''),
          NULLIF(s.metadata ->> 'client_question_id', '')
        ),
        'staging_status', s.staging_status,
        'grade_level', s.grade_level,
        'subject_id', s.subject_id,
        'subject_name', sub.name,
        'topic_id', s.proposed_topic_id,
        'topic_name', t.name,
        'subtopic_id', s.proposed_subtopic_id,
        'subtopic_name', st.name,
        'outcome_code', s.metadata ->> 'outcome_code',
        'required_outcome_id', s.metadata ->> 'required_outcome_id',
        'curriculum_version_id', s.proposed_curriculum_version_id,
        'question_text', s.question_text,
        'options', jsonb_build_object(
          'A', s.option_a, 'B', s.option_b, 'C', s.option_c,
          'D', s.option_d, 'E', s.option_e
        ),
        'content_snapshot', jsonb_build_object(
          'question_text', s.question_text,
          'option_a', s.option_a, 'option_b', s.option_b,
          'option_c', s.option_c, 'option_d', s.option_d,
          'option_e', s.option_e,
          'proposed_correct_answer', s.proposed_correct_answer,
          'grade_level', s.grade_level,
          'subject_id', s.subject_id,
          'topic_id', s.proposed_topic_id,
          'subtopic_id', s.proposed_subtopic_id,
          'solve_time_seconds', s.proposed_solve_time_seconds,
          'curriculum_version_id', s.proposed_curriculum_version_id
        ),
        'gates', jsonb_build_object(
          'answer', jsonb_build_object(
            'run_id', ans.id,
            'status', ans.consensus_status,
            'human_decision', ans.human_decision,
            'human_reviewed_at', ans.human_reviewed_at,
            'consensus_answer', ans.consensus_answer,
            'solver_1_model', ans.solver_1_model,
            'solver_2_model', ans.solver_2_model
          ),
          'curriculum', jsonb_build_object(
            'run_id', cur.id,
            'status', cur.status,
            'human_decision', cur.human_decision,
            'human_review_required', cur.human_review_required,
            'human_reviewed_at', cur.human_reviewed_at
          ),
          'quality', jsonb_build_object(
            'run_id', qua.id,
            'status', qua.status,
            'human_decision', qua.human_decision,
            'human_review_required', qua.human_review_required,
            'human_reviewed_at', qua.human_reviewed_at,
            'consensus_quality_score', qua.consensus_quality_score
          ),
          'solve_time', jsonb_build_object(
            'run_id', sol.id,
            'status', sol.status,
            'human_decision', sol.human_decision,
            'human_review_required', sol.human_review_required,
            'consensus_total_seconds', sol.consensus_total_seconds
          ),
          'originality', jsonb_build_object(
            'run_id', ori.id,
            'status', ori.status,
            'human_decision', ori.human_decision,
            'human_review_required', ori.human_review_required,
            'consensus_originality_score', ori.consensus_originality_score,
            'copyright_risk_level', ori.copyright_risk_level
          )
        ),
        'readiness', jsonb_build_object(
          'run_id', rea.id,
          'status', rea.readiness_status,
          'score', rea.readiness_score,
          'blockers', rea.blocking_reasons,
          'warnings', rea.warnings,
          'evaluated_at', rea.evaluated_at
        ),
        'bulk', bl.b
      ) AS row_jsonb
    FROM public.candidate_batch_candidate_results r
    JOIN public.ai_question_staging s
      ON s.id = r.staging_question_id
    LEFT JOIN public.subjects sub
      ON sub.id = s.subject_id
    LEFT JOIN public.topics t
      ON t.id = s.proposed_topic_id
    LEFT JOIN public.subtopics st
      ON st.id = s.proposed_subtopic_id
    LEFT JOIN public.ai_answer_verification_runs ans
      ON ans.staging_question_id = r.staging_question_id
    LEFT JOIN public.ai_curriculum_fit_runs cur
      ON cur.staging_question_id = r.staging_question_id
    LEFT JOIN public.ai_question_quality_runs qua
      ON qua.staging_question_id = r.staging_question_id
    LEFT JOIN public.ai_solve_time_verification_runs sol
      ON sol.staging_question_id = r.staging_question_id
    LEFT JOIN public.ai_originality_verification_runs ori
      ON ori.staging_question_id = r.staging_question_id
    LEFT JOIN public.ai_question_readiness_runs rea
      ON rea.staging_question_id = r.staging_question_id
    LEFT JOIN LATERAL (
      SELECT jsonb_build_object(
        'pending', count(*) FILTER (WHERE bt.status = 'pending'),
        'running', count(*) FILTER (WHERE bt.status = 'running'),
        'completed', count(*) FILTER (WHERE bt.status = 'completed'),
        'failed', count(*) FILTER (WHERE bt.status = 'failed'),
        'skipped', count(*) FILTER (WHERE bt.status = 'skipped')
      ) AS b
      FROM public.admin_bulk_gate_tasks bt
      JOIN public.admin_bulk_gate_runs br
        ON br.id = bt.bulk_run_id
      WHERE bt.staging_question_id = r.staging_question_id
        AND br.batch_id = p_batch_id
    ) bl ON true
    WHERE r.batch_id = p_batch_id
  ) q;
$fn2$;

REVOKE ALL ON FUNCTION private.bulk_gate_candidate_rows(uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.bulk_gate_candidate_rows(uuid)
  TO service_role;

-- ------------------------------------------------------------
-- 11) KASA ZİNCİR SARMALAYICILARI (186 iş motoru — operatör kimliği)
-- review_and_promote_ai_question (039) ve 040 aktivasyon RPC'leri İNSAN
-- oturumu (auth.uid) + questions.approve / ai.manage yetkisi ister;
-- service_role doğrudan çağıramaz. Sarmalayıcılar YALNIZ service_role'e
-- açıktır, işin oluşturan operatörünü claims'e yazar ve MEVCUT RPC'yi
-- aynen çağırır — yeni yazma noktası yoktur, yetki kontrolü RPC'nin
-- içinde kalır (operatör yetkisizse orijinal RPC REDDEDER).
-- place_question_in_weekly_vault (171) service_role'e zaten açık olduğu
-- için sarmalanmaz; p_actor operatörle geçilir.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_toplu_denetim_kasa_onayla(
  p_staging_question_id uuid,
  p_operator_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '30s'
AS $fn$
DECLARE
  v_eski text;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required.';
  END IF;
  IF p_operator_id IS NULL THEN
    RAISE EXCEPTION 'Operator (is olusturan) kimligi zorunludur.';
  END IF;
  v_eski := current_setting('request.jwt.claims', true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', p_operator_id, 'role', 'service_role')::text,
    true);
  RETURN public.review_and_promote_ai_question(
    p_staging_question_id, 'approve',
    'Toplu is motoru — denetimden gecen adayin nihai onayi (186 isi).');
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('request.jwt.claims', coalesce(v_eski, '{}'), true);
  RAISE;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_toplu_denetim_kasa_hazirlik(
  p_question_id uuid,
  p_operator_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '30s'
AS $fn$
DECLARE
  v_eski text;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required.';
  END IF;
  IF p_operator_id IS NULL THEN
    RAISE EXCEPTION 'Operator (is olusturan) kimligi zorunludur.';
  END IF;
  v_eski := current_setting('request.jwt.claims', true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', p_operator_id, 'role', 'service_role')::text,
    true);
  RETURN public.check_question_activation_readiness(p_question_id);
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('request.jwt.claims', coalesce(v_eski, '{}'), true);
  RAISE;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_toplu_denetim_kasa_aktivle(
  p_question_id uuid,
  p_reason text,
  p_operator_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '30s'
AS $fn$
DECLARE
  v_eski text;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required.';
  END IF;
  IF p_operator_id IS NULL THEN
    RAISE EXCEPTION 'Operator (is olusturan) kimligi zorunludur.';
  END IF;
  v_eski := current_setting('request.jwt.claims', true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', p_operator_id, 'role', 'service_role')::text,
    true);
  RETURN public.activate_question_for_students(p_question_id, p_reason);
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('request.jwt.claims', coalesce(v_eski, '{}'), true);
  RAISE;
END;
$fn$;

REVOKE ALL ON FUNCTION public.admin_toplu_denetim_kasa_onayla(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_toplu_denetim_kasa_hazirlik(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_toplu_denetim_kasa_aktivle(uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_toplu_denetim_kasa_onayla(uuid, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_toplu_denetim_kasa_hazirlik(uuid, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_toplu_denetim_kasa_aktivle(uuid, text, uuid)
  TO service_role;

-- ------------------------------------------------------------
-- 9) YAMALAR (184 genişletme + 134 claim kuyruk ayrımı)
-- ------------------------------------------------------------

-- Yama: 184 imzası genişletilir (çoklu konu, alt konu, zorluk, hedef kasa,
-- QA testi hariç tutma). Eski imza düşürülür ki PostgREST tek fonksiyon görsün.
DROP FUNCTION IF EXISTS public.admin_toplu_denetim_adaylari(
  uuid, smallint[], uuid, text, uuid[], integer, integer
);

CREATE OR REPLACE FUNCTION public.admin_toplu_denetim_adaylari(
  p_subject_id uuid,
  p_grades smallint[] DEFAULT NULL,
  p_topic_id uuid DEFAULT NULL,
  p_group text DEFAULT NULL,
  p_staging_ids uuid[] DEFAULT NULL,
  p_offset integer DEFAULT 0,
  p_limit integer DEFAULT 50,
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
  -- 186: çoklu konu tek parametrede birleştirilir (geriye dönük uyumlu).
  IF p_topic_id IS NOT NULL THEN
    p_topic_ids := coalesce(p_topic_ids, ARRAY[]::uuid[]) || ARRAY[p_topic_id];
  END IF;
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
      AND (p_topic_ids IS NULL OR s.proposed_topic_id = ANY (p_topic_ids))
      AND (p_subtopic_id IS NULL OR s.proposed_subtopic_id = p_subtopic_id)
      AND (p_difficulty IS NULL OR s.proposed_difficulty = p_difficulty)
      -- 186: QA test adayları operatör seçimlerinden hariçtir (metadata qa_fixture).
      AND (p_include_test OR (b.metadata ->> 'qa_fixture') IS DISTINCT FROM 'true')
      -- 186: hedef kasa filtresi (178/181 soy hattı ile aynı çözümleme).
      AND (p_target_vault_id IS NULL OR coalesce(
            (SELECT qgrv.vault_id
               FROM public.question_generation_requests qgrv
              WHERE qgrv.id =
                CASE WHEN NULLIF(s.metadata ->> 'generation_request_id', '')
                          ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                     THEN NULLIF(s.metadata ->> 'generation_request_id', '')::uuid
                END
              LIMIT 1),
            CASE WHEN NULLIF(s.metadata ->> 'target_vault_id', '')
                      ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                 THEN NULLIF(s.metadata ->> 'target_vault_id', '')::uuid
            END
          ) = p_target_vault_id)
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
  uuid, smallint[], uuid, text, uuid[], integer, integer,
  uuid[], uuid, text, uuid, boolean
) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.admin_toplu_denetim_adaylari(
  uuid, smallint[], uuid, text, uuid[], integer, integer,
  uuid[], uuid, text, uuid, boolean
) TO authenticated, service_role;

-- Yama: claim_bulk_gate_tasks kuyruk filtresi + küresel duraklatma ile
-- yeniden oluşturulur (134 sözleşmesi AYNEN korunur).
DROP FUNCTION IF EXISTS public.claim_bulk_gate_tasks(text, integer, integer);

CREATE OR REPLACE FUNCTION public.claim_bulk_gate_tasks(
  p_worker_id text,
  p_limit integer DEFAULT 1,
  p_lease_seconds integer DEFAULT 300,
  p_kuyruk text DEFAULT 'gercek'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_task record;
  v_ctx record;
  v_model text;
  v_items jsonb := '[]'::jsonb;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required.';
  END IF;

  -- 186: kuyruk ayrımı (gercek/test) + küresel duraklatma. Gerçek kuyruk
  -- operatör Başlat/Devam Et demeden işlenmez; test kuyruğu QA'da açıktır.
  IF p_kuyruk IS NULL OR p_kuyruk NOT IN ('gercek', 'test', 'hepsi') THEN
    p_kuyruk := 'gercek';
  END IF;
  IF p_kuyruk <> 'test' AND EXISTS (
    SELECT 1 FROM public.admin_toplu_denetim_kuyruk_durumu
     WHERE kuyruk = 'gercek' AND durum = 'duraklatildi'
  ) THEN
    RETURN jsonb_build_object('tasks', '[]'::jsonb,
      'note', 'gercek-kuyruk-duraklatildi');
  END IF;
  IF p_kuyruk = 'test' AND EXISTS (
    SELECT 1 FROM public.admin_toplu_denetim_kuyruk_durumu
     WHERE kuyruk = 'test' AND durum = 'duraklatildi'
  ) THEN
    RETURN jsonb_build_object('tasks', '[]'::jsonb,
      'note', 'test-kuyrugu-duraklatildi');
  END IF;

  -- 5.0) Lease'i süresi geçmiş ve deneme hakkı bitmiş görev kalıcı
  --      'running' OLAMAZ: teknik hata olarak kapatılır (sonraki koşumda
  --      yeniden deneme yolu 'retry_failed_bulk_gate_tasks' ile açıktır).
  UPDATE public.admin_bulk_gate_tasks t
  SET
    status = 'failed',
    error_code = COALESCE(t.error_code, 'lease_expiration_exhausted'),
    error_message = COALESCE(t.error_message,
      'Lease expired after the maximum 3 controlled attempts; task was not left running.'),
    completed_at = now(),
    claimed_by = NULL,
    lease_expires_at = NULL
  FROM public.admin_bulk_gate_runs r
  WHERE r.id = t.bulk_run_id
    AND t.status = 'running'
    AND t.attempt_count >= 3
    AND t.lease_expires_at IS NOT NULL
    AND t.lease_expires_at < now();

  -- 5.1) Yeni iş veya süresi dolmuş (hakkı bitmemiş) iş alımı.
  FOR v_task IN
    WITH candidates AS (
      SELECT t.id
      FROM public.admin_bulk_gate_tasks t
      JOIN public.admin_bulk_gate_runs r
        ON r.id = t.bulk_run_id
      LEFT JOIN public.candidate_question_batches qb
        ON qb.id = r.batch_id
      WHERE (
              t.status = 'pending'
              OR (
                t.status = 'running'
                AND t.attempt_count < 3
                AND t.lease_expires_at IS NOT NULL
                AND t.lease_expires_at < now()
              )
            )
        AND r.stop_requested = false
        -- 186: gerçek/test kuyruğu ayrımı (batch metadata qa_fixture).
        AND (
          p_kuyruk = 'hepsi'
          OR (p_kuyruk = 'test'
              AND (qb.metadata ->> 'qa_fixture') = 'true')
          OR (p_kuyruk = 'gercek'
              AND coalesce((qb.metadata ->> 'qa_fixture'), '') <> 'true')
        )
      ORDER BY t.created_at ASC, t.id ASC
      FOR UPDATE OF t SKIP LOCKED
      LIMIT GREATEST(COALESCE(p_limit, 1), 1)
    )
    UPDATE public.admin_bulk_gate_tasks t
    SET
      status = 'running',
      claimed_by = p_worker_id,
      lease_expires_at = now()
        + make_interval(secs => GREATEST(COALESCE(p_lease_seconds, 300), 30)),
      started_at = COALESCE(t.started_at, now()),
      attempt_count = t.attempt_count + 1
    FROM candidates c
    WHERE t.id = c.id
    RETURNING
      t.id,
      t.bulk_run_id,
      t.staging_question_id,
      t.candidate_position,
      t.gate_key,
      t.gate_role,
      t.attempt_count,
      t.gate_run_id,
      t.content_snapshot
  LOOP
    SELECT r.model
    INTO v_model
    FROM public.admin_bulk_gate_runs r
    WHERE r.id = v_task.bulk_run_id;

    SELECT
      COALESCE(
        NULLIF(s.metadata ->> 'client_question_id', ''),
        s.metadata ->> 'client_question_id'
      ) AS client_question_id,
      sub.name AS subject_name,
      s.question_text,
      s.option_a, s.option_b, s.option_c, s.option_d, s.option_e,
      s.proposed_correct_answer,
      s.grade_level,
      s.subject_id,
      s.proposed_topic_id,
      s.proposed_subtopic_id,
      s.proposed_solve_time_seconds,
      s.proposed_curriculum_version_id,
      s.metadata ->> 'outcome_code' AS outcome_code
    INTO v_ctx
    FROM public.ai_question_staging s
    LEFT JOIN public.subjects sub
      ON sub.id = s.subject_id
    WHERE s.id = v_task.staging_question_id;

    v_items := v_items || jsonb_build_object(
      'task_id', v_task.id,
      'bulk_run_id', v_task.bulk_run_id,
      'staging_question_id', v_task.staging_question_id,
      'candidate_position', v_task.candidate_position,
      'gate_key', v_task.gate_key,
      'gate_role', v_task.gate_role,
      'attempt_count', v_task.attempt_count,
      'gate_run_id', v_task.gate_run_id,
      'content_snapshot', v_task.content_snapshot,
      'current_snapshot', jsonb_build_object(
        'question_text', v_ctx.question_text,
        'option_a', v_ctx.option_a,
        'option_b', v_ctx.option_b,
        'option_c', v_ctx.option_c,
        'option_d', v_ctx.option_d,
        'option_e', v_ctx.option_e,
        'proposed_correct_answer', v_ctx.proposed_correct_answer,
        'grade_level', v_ctx.grade_level,
        'subject_id', v_ctx.subject_id,
        'topic_id', v_ctx.proposed_topic_id,
        'subtopic_id', v_ctx.proposed_subtopic_id,
        'solve_time_seconds', v_ctx.proposed_solve_time_seconds,
        'curriculum_version_id', v_ctx.proposed_curriculum_version_id
      ),
      'model', v_model,
      'blind_context', jsonb_build_object(
        'clientQuestionId', v_ctx.client_question_id,
        'subjectName', COALESCE(v_ctx.subject_name, 'Matematik'),
        'questionText', v_ctx.question_text,
        'options', jsonb_build_object(
          'A', v_ctx.option_a,
          'B', v_ctx.option_b,
          'C', v_ctx.option_c,
          'D', v_ctx.option_d,
          'E', v_ctx.option_e
        ),
        'gradeLevel', v_ctx.grade_level,
        'subjectId', v_ctx.subject_id,
        'topicId', v_ctx.proposed_topic_id,
        'subtopicId', v_ctx.proposed_subtopic_id,
        'curriculumVersionId', v_ctx.proposed_curriculum_version_id,
        'outcomeCode', v_ctx.outcome_code
      )
    );
  END LOOP;

  RETURN jsonb_build_object(
    'claimed_count', jsonb_array_length(v_items),
    'tasks', v_items
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_bulk_gate_tasks(  text, integer, integer, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.claim_bulk_gate_tasks(  text, integer, integer, text
) TO service_role;

COMMIT;
