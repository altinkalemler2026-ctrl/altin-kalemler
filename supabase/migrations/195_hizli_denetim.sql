-- ============================================================
-- 195_hizli_denetim.sql — HIZLI DENETİM MODU (QA-first)
-- ============================================================
-- Sözleşme (operatör kararı, 2026-12-17):
--   * Operatör panelden denetim türü seçer: Hızlı | Kapsamlı.
--     Kapsamlı akış (gate görevleri + worker + model) AYNEN devam eder.
--   * Hızlı denetim Yalnız programatiktir: soru kökü, A–E seçenekleri,
--     seçenek farklılığı, tek anahtar, A–E aralığı, çözüm+gerekçe,
--     taksonomi, müfredat sürümü, hedef kasa, mükerrerlik (normalize
--     hash + benzerlik skoru), zorunlu alanlar. Model çağrısı YOKTUR.
--   * Basit biçim hataları (boşluk/NBSP, seçenek etiketi) otomatik
--     düzeltilir; eksik/çelişkili sorular karantinaya alınır.
--   * Geçen sorular AYRI durumla kaydedilir: staging_status
--     'quick_approved' (karantina: 'quick_karantina'). Akademik
--     doğrulama kaydı (answer/curriculum/quality/solve/originality
--     run) ÜRETİLMEZ.
--   * Operatörün toplu nihai onayı + kasa aktarımı mevcut mekanizmayı
--     kullanır: review_and_promote_ai_question'a EKLENEN tek dal,
--     geçerli (içerik hash'i tutan) hızlı-denetim kaydı varsa 5
--     akademik kapının YOKLUĞUNU ikame eder. Başarısız doğrulama,
--     readiness blocked/rejected ve telif blokajları AYNEN geçerlidir.
--     Kapsamlı adaylar (geçerli hızlı kaydı olmayan) mevcut yoldan
--     DEĞİŞMEDEN geçer.
--   * Canlı 6.088 adaylık denetime ve eski kuyruğa etki YOKTUR:
--     yeni dal yalnız quick_* durumunda/geçerli hızlı kaydı olan
--     adaylarda aktiftir; hızlı çalıştırıcı pending/running görevi
--     veya akademik kapı kaydı olan adayları atlar.
-- ============================================================

-- ------------------------------------------------------------
-- §1) staging_status DOMAIN genişletmesi (yalnız eklenen değerler;
--     mevcut satırlar kümenin alt kümesi olmaya devam eder).
-- ------------------------------------------------------------
ALTER TABLE public.ai_question_staging
  DROP CONSTRAINT ai_question_staging_staging_status_check;

ALTER TABLE public.ai_question_staging
  ADD CONSTRAINT ai_question_staging_staging_status_check CHECK (
    staging_status = ANY (ARRAY[
      'draft', 'extracted', 'validating', 'needs_review', 'approved',
      'rejected', 'promoted',
      -- 195: Hızlı denetim durumları
      'quick_approved', 'quick_karantina'
    ])
  );

-- ------------------------------------------------------------
-- §2) Hızlı denetim kayıt tablosu (aday geçmişi — append-only).
--     Akademik doğrulama kaydı DEĞİLDİR; operasyonel denetim türü
--     ve gerçekleştirilen kontrollerin kanıtıdır.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.hizli_denetim_kayitlari (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staging_question_id uuid NOT NULL
    REFERENCES public.ai_question_staging(id) ON DELETE CASCADE,
  denetim_turu        text NOT NULL DEFAULT 'hizli'
    CHECK (denetim_turu = 'hizli'),
  durum               text NOT NULL
    CHECK (durum IN ('gecmis', 'duzeltilerek_gecmis', 'karantina')),
  kontroller          jsonb NOT NULL,           -- [{kod, ad, durum, detay}]
  otomatik_duzeltmeler jsonb NOT NULL DEFAULT '[]'::jsonb,
  karantina_nedenleri jsonb NOT NULL DEFAULT '[]'::jsonb,
  icerik_hasha        text NOT NULL,            -- E6 fensi ile aynı anahtar kümesi
  kaynak              text NOT NULL DEFAULT 'panel'
    CHECK (kaynak IN ('panel', 'api')),
  calistiran          uuid,
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS hizli_denetim_kayitlari_staging_idx
  ON public.hizli_denetim_kayitlari (staging_question_id, created_at DESC);

ALTER TABLE public.hizli_denetim_kayitlari ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.hizli_denetim_kayitlari FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.hizli_denetim_kayitlari TO service_role;

-- ------------------------------------------------------------
-- §3) Yardımcılar: normalizasyon + içerik hash'i.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.hizli_norm_metin(p_metin text)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path TO ''
AS $fn$
  SELECT nullif(
    regexp_replace(
      btrim(replace(replace(coalesce(p_metin, ''), chr(160), ' '), chr(8203), '')),
      '\s+', ' ', 'g'
    ),
    ''
  );
$fn$;

-- Seçenek normalizasyonu: metin normalizasyonu + baştaki "A) / B. / c -"
-- etiket kalıntısının soyulması (yalnız açık etiket öneklerinde).
CREATE OR REPLACE FUNCTION private.hizli_norm_secenek(p_metin text)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path TO ''
AS $fn$
  SELECT private.hizli_norm_metin(
    regexp_replace(
      coalesce(private.hizli_norm_metin(p_metin), ''),
      '^[A-Ea-e]\s*[.).:]\s*[-–—]?\s+',
      '',
      ''
    )
  );
$fn$;

-- E6 gönderim fensi ile BİREBİR aynı anahtar kümesi; hızlı-denetim
-- kaydının tazelik ölçütüdür (içerik değişirse kaydı geçersiz olur).
CREATE OR REPLACE FUNCTION private.hizli_icerik_hashi(p_staging_question_id uuid)
RETURNS text
LANGUAGE sql STABLE
SET search_path TO ''
AS $fn$
  SELECT md5(coalesce(jsonb_build_object(
    'question_text',          s.question_text,
    'option_a',               s.option_a,
    'option_b',               s.option_b,
    'option_c',               s.option_c,
    'option_d',               s.option_d,
    'option_e',               s.option_e,
    'proposed_correct_answer', s.proposed_correct_answer,
    'grade_level',            s.grade_level,
    'subject_id',             s.subject_id,
    'topic_id',               s.proposed_topic_id,
    'subtopic_id',            s.proposed_subtopic_id,
    'solve_time_seconds',     s.proposed_solve_time_seconds,
    'curriculum_version_id',  s.proposed_curriculum_version_id
  )::text, ''))
  FROM public.ai_question_staging s
  WHERE s.id = p_staging_question_id;
$fn$;

REVOKE ALL ON FUNCTION private.hizli_norm_metin(text)     FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.hizli_norm_secenek(text)   FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.hizli_icerik_hashi(uuid)   FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.hizli_norm_metin(text)   TO service_role;
GRANT EXECUTE ON FUNCTION private.hizli_norm_secenek(text) TO service_role;
GRANT EXECUTE ON FUNCTION private.hizli_icerik_hashi(uuid) TO service_role;

-- ------------------------------------------------------------
-- §4) Kontrol motoru (STABLE, salt-okunur; hiçbir şey yazmaz).
--     Dönüş: {durum, kontroller[], otomatik_duzeltmeler[],
--             karantina_nedenleri[], duzeltilmis{}}
--     Kontroller hata verirse durum=karantina; düzeltme uygulandıysa
--     ve hata yoksa duzeltilerek_gecmis; aksi halde gecmis.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.hizli_denetim_kontrol(p_staging_question_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE
SET search_path TO ''
AS $fn$
DECLARE
  v_s      public.ai_question_staging%ROWTYPE;
  v_topic  public.topics%ROWTYPE;
  v_sub    public.subtopics%ROWTYPE;
  v_cv     public.curriculum_versions%ROWTYPE;
  v_vault  public.question_vaults%ROWTYPE;
  v_k      jsonb := '[]'::jsonb;   -- kontroller
  v_duz    jsonb := '[]'::jsonb;   -- otomatik düzeltmeler
  v_ned    jsonb := '[]'::jsonb;   -- karantina nedenleri (hata kodları)
  v_kok text; v_a text; v_b text; v_c text; v_d text; v_e text;
  v_sec_bos text := '';
  v_ciftler text := '';
  v_sol     jsonb;
  v_cozum_var boolean;
  v_gerekce_var boolean;
  v_tv      text;
  v_tv_uuid uuid;
  v_ben     numeric;
  v_eksik   text := '';
  v_durum   text;
  v_muk    boolean := false;
  v_norm_if text;
BEGIN
  SELECT * INTO v_s
    FROM public.ai_question_staging
   WHERE id = p_staging_question_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Hizli denetim: aday bulunamadi: %', p_staging_question_id;
  END IF;

  -- ---- Otomatik düzeltme hedefleri (basit biçim hataları) ----
  v_kok := private.hizli_norm_metin(v_s.question_text);
  v_a := private.hizli_norm_secenek(v_s.option_a);
  v_b := private.hizli_norm_secenek(v_s.option_b);
  v_c := private.hizli_norm_secenek(v_s.option_c);
  v_d := private.hizli_norm_secenek(v_s.option_d);
  v_e := private.hizli_norm_secenek(v_s.option_e);

  IF v_kok IS DISTINCT FROM v_s.question_text THEN
    v_duz := v_duz || jsonb_build_object(
      'alan', 'question_text', 'kural', 'bosluk-temizligi',
      'eski', v_s.question_text, 'yeni', v_kok);
  END IF;
  IF v_a IS DISTINCT FROM v_s.option_a THEN
    v_duz := v_duz || jsonb_build_object(
      'alan', 'option_a',
      'kural', CASE WHEN v_s.option_a ~* '^\s*[A-Ea-e]\s*[.).:]' THEN 'secenek-etiketi-ve-bosluk-temizligi' ELSE 'bosluk-temizligi' END,
      'eski', v_s.option_a, 'yeni', v_a);
  END IF;
  IF v_b IS DISTINCT FROM v_s.option_b THEN
    v_duz := v_duz || jsonb_build_object(
      'alan', 'option_b',
      'kural', CASE WHEN v_s.option_b ~* '^\s*[A-Ea-e]\s*[.).:]' THEN 'secenek-etiketi-ve-bosluk-temizligi' ELSE 'bosluk-temizligi' END,
      'eski', v_s.option_b, 'yeni', v_b);
  END IF;
  IF v_c IS DISTINCT FROM v_s.option_c THEN
    v_duz := v_duz || jsonb_build_object(
      'alan', 'option_c',
      'kural', CASE WHEN v_s.option_c ~* '^\s*[A-Ea-e]\s*[.).:]' THEN 'secenek-etiketi-ve-bosluk-temizligi' ELSE 'bosluk-temizligi' END,
      'eski', v_s.option_c, 'yeni', v_c);
  END IF;
  IF v_d IS DISTINCT FROM v_s.option_d THEN
    v_duz := v_duz || jsonb_build_object(
      'alan', 'option_d',
      'kural', CASE WHEN v_s.option_d ~* '^\s*[A-Ea-e]\s*[.).:]' THEN 'secenek-etiketi-ve-bosluk-temizligi' ELSE 'bosluk-temizligi' END,
      'eski', v_s.option_d, 'yeni', v_d);
  END IF;
  IF v_e IS DISTINCT FROM v_s.option_e THEN
    v_duz := v_duz || jsonb_build_object(
      'alan', 'option_e',
      'kural', CASE WHEN v_s.option_e ~* '^\s*[A-Ea-e]\s*[.).:]' THEN 'secenek-etiketi-ve-bosluk-temizligi' ELSE 'bosluk-temizligi' END,
      'eski', v_s.option_e, 'yeni', v_e);
  END IF;

  -- ---- 1) Soru kökü mevcut mu ----
  IF v_kok IS NULL THEN
    v_k := v_k || jsonb_build_object('kod','soru_koku','ad','Soru kökü mevcut','durum','hata','detay','Soru kökü boş.');
    v_ned := v_ned || '["soru_koku"]'::jsonb;
  ELSE
    v_k := v_k || jsonb_build_object('kod','soru_koku','ad','Soru kökü mevcut','durum','gecti','detay',NULL);
  END IF;

  -- ---- 2) A, B, C, D, E seçenekleri mevcut mu ----
  IF v_a IS NULL THEN v_sec_bos := v_sec_bos || 'A,'; END IF;
  IF v_b IS NULL THEN v_sec_bos := v_sec_bos || 'B,'; END IF;
  IF v_c IS NULL THEN v_sec_bos := v_sec_bos || 'C,'; END IF;
  IF v_d IS NULL THEN v_sec_bos := v_sec_bos || 'D,'; END IF;
  IF v_e IS NULL THEN v_sec_bos := v_sec_bos || 'E,'; END IF;
  IF v_sec_bos <> '' THEN
    v_k := v_k || jsonb_build_object('kod','bes_secenek','ad','A–E seçenekleri mevcut','durum','hata',
      'detay','Eksik seçenekler: ' || btrim(v_sec_bos, ','));
    v_ned := v_ned || '["bes_secenek"]'::jsonb;
  ELSE
    v_k := v_k || jsonb_build_object('kod','bes_secenek','ad','A–E seçenekleri mevcut','durum','gecti','detay',NULL);
  END IF;

  -- ---- 3) Beş seçenek birbirinden farklı mı ----
  IF v_sec_bos = '' THEN
    IF (v_a = v_b) THEN v_ciftler := v_ciftler || 'A=B,'; END IF;
    IF (v_a = v_c) THEN v_ciftler := v_ciftler || 'A=C,'; END IF;
    IF (v_a = v_d) THEN v_ciftler := v_ciftler || 'A=D,'; END IF;
    IF (v_a = v_e) THEN v_ciftler := v_ciftler || 'A=E,'; END IF;
    IF (v_b = v_c) THEN v_ciftler := v_ciftler || 'B=C,'; END IF;
    IF (v_b = v_d) THEN v_ciftler := v_ciftler || 'B=D,'; END IF;
    IF (v_b = v_e) THEN v_ciftler := v_ciftler || 'B=E,'; END IF;
    IF (v_c = v_d) THEN v_ciftler := v_ciftler || 'C=D,'; END IF;
    IF (v_c = v_e) THEN v_ciftler := v_ciftler || 'C=E,'; END IF;
    IF (v_d = v_e) THEN v_ciftler := v_ciftler || 'D=E,'; END IF;
    IF v_ciftler <> '' THEN
      v_k := v_k || jsonb_build_object('kod','secenekler_farkli','ad','Seçenekler birbirinden farklı','durum','hata',
        'detay','Özdeş seçenekler: ' || btrim(v_ciftler, ','));
      v_ned := v_ned || '["secenekler_farkli"]'::jsonb;
    ELSE
      v_k := v_k || jsonb_build_object('kod','secenekler_farkli','ad','Seçenekler birbirinden farklı','durum','gecti','detay',NULL);
    END IF;
  ELSE
    v_k := v_k || jsonb_build_object('kod','secenekler_farkli','ad','Seçenekler birbirinden farklı','durum','uyari','detay','Seçenek eksikliği nedeniyle atlandı.');
  END IF;

  -- ---- 4) Cevap anahtarı yalnızca bir seçenek gösteriyor mu ----
  -- (DB CHECK yalnız tek A–E harfine izin verir; NULL = anahtar yok.)
  IF v_s.proposed_correct_answer IS NULL THEN
    v_k := v_k || jsonb_build_object('kod','anahtar_tek','ad','Cevap anahtarı tek seçenek','durum','hata','detay','Cevap anahtarı boş.');
    v_ned := v_ned || '["anahtar_tek"]'::jsonb;
  ELSE
    v_k := v_k || jsonb_build_object('kod','anahtar_tek','ad','Cevap anahtarı tek seçenek','durum','gecti','detay',NULL);
  END IF;

  -- ---- 5) Cevap harfi A–E aralığında mı ----
  IF v_s.proposed_correct_answer IS NOT NULL AND v_s.proposed_correct_answer !~ '^[A-E]$' THEN
    v_k := v_k || jsonb_build_object('kod','anahtar_aralik','ad','Cevap harfi A–E aralığında','durum','hata',
      'detay','Anahtar: ' || v_s.proposed_correct_answer);
    v_ned := v_ned || '["anahtar_aralik"]'::jsonb;
  ELSE
    v_k := v_k || jsonb_build_object('kod','anahtar_aralik','ad','Cevap harfi A–E aralığında','durum','gecti','detay',NULL);
  END IF;

  -- ---- 6) Çözüm ve gerekçe alanları mevcut mu ----
  v_sol := coalesce(v_s.metadata -> 'solution', '{}'::jsonb);
  v_cozum_var := coalesce(
    nullif(regexp_replace(coalesce(
      (SELECT string_agg(x, ' ') FROM jsonb_array_elements_text(
         CASE WHEN jsonb_typeof(v_sol -> 'steps') = 'array' THEN v_sol -> 'steps' ELSE '[]'::jsonb END
      ) x), ''), '\s', '', 'g'), '') <> ''
    OR nullif(regexp_replace(coalesce(v_sol ->> 'method','') || coalesce(v_sol ->> 'result',''), '\s', '', 'g'), '') <> '',
    false);
  v_gerekce_var := nullif(regexp_replace(coalesce(v_sol ->> 'correctAnswerJustification',''), '\s', '', 'g'), '') IS NOT NULL;
  IF NOT v_cozum_var AND NOT v_gerekce_var THEN
    v_k := v_k || jsonb_build_object('kod','cozum_gerekce','ad','Çözüm ve gerekçe mevcut','durum','hata','detay','Çözüm ve gerekçe alanları boş.');
    v_ned := v_ned || '["cozum_gerekce"]'::jsonb;
  ELSIF NOT v_cozum_var THEN
    v_k := v_k || jsonb_build_object('kod','cozum_gerekce','ad','Çözüm ve gerekçe mevcut','durum','hata','detay','Çözüm adımları boş.');
    v_ned := v_ned || '["cozum_gerekce"]'::jsonb;
  ELSIF NOT v_gerekce_var THEN
    v_k := v_k || jsonb_build_object('kod','cozum_gerekce','ad','Çözüm ve gerekçe mevcut','durum','hata','detay','Cevap gerekçesi boş.');
    v_ned := v_ned || '["cozum_gerekce"]'::jsonb;
  ELSE
    v_k := v_k || jsonb_build_object('kod','cozum_gerekce','ad','Çözüm ve gerekçe mevcut','durum','gecti','detay',NULL);
  END IF;

  -- ---- 7) Ders, sınıf, konu, alt konu uygun mu ----
  IF v_s.subject_id IS NULL OR v_s.grade_level IS NULL OR v_s.proposed_topic_id IS NULL THEN
    v_k := v_k || jsonb_build_object('kod','taksonomi','ad','Ders/sınıf/konu uygun','durum','hata',
      'detay','Ders, sınıf veya konu bağlanmamış.');
    v_ned := v_ned || '["taksonomi"]'::jsonb;
  ELSE
    SELECT * INTO v_topic FROM public.topics WHERE id = v_s.proposed_topic_id;
    IF NOT FOUND THEN
      v_k := v_k || jsonb_build_object('kod','taksonomi','ad','Ders/sınıf/konu uygun','durum','hata','detay','Konu kaydı bulunamadı.');
      v_ned := v_ned || '["taksonomi"]'::jsonb;
    ELSIF v_topic.subject_id IS DISTINCT FROM v_s.subject_id
       OR v_topic.grade_level IS DISTINCT FROM v_s.grade_level THEN
      v_k := v_k || jsonb_build_object('kod','taksonomi','ad','Ders/sınıf/konu uygun','durum','hata',
        'detay','Konu, ders/sınıf eşlemesiyle çelişiyor.');
      v_ned := v_ned || '["taksonomi"]'::jsonb;
    ELSE
      v_k := v_k || jsonb_build_object('kod','taksonomi','ad','Ders/sınıf/konu uygun','durum','gecti','detay',NULL);
    END IF;
    -- Alt konu: gerçek veri çoğunlukla boş; yoksa uyarı, yanlışsa hata.
    IF v_s.proposed_subtopic_id IS NULL THEN
      v_k := v_k || jsonb_build_object('kod','taksonomi_altkonu','ad','Alt konu bağlı','durum','uyari',
        'detay','Alt konu henüz bağlanmadı; kasa yerleşiminde operatör seçecek.');
    ELSE
      SELECT * INTO v_sub FROM public.subtopics WHERE id = v_s.proposed_subtopic_id;
      IF NOT FOUND OR (v_topic.id IS NOT NULL AND v_sub.topic_id IS DISTINCT FROM v_topic.id) THEN
        v_k := v_k || jsonb_build_object('kod','taksonomi_altkonu','ad','Alt konu bağlı','durum','hata',
          'detay','Alt konu konusuyla çelişiyor veya bulunamadı.');
        v_ned := v_ned || '["taksonomi_altkonu"]'::jsonb;
      ELSE
        v_k := v_k || jsonb_build_object('kod','taksonomi_altkonu','ad','Alt konu bağlı','durum','gecti','detay',NULL);
      END IF;
    END IF;
  END IF;

  -- ---- 8) Müfredat eşleşmesi geçerli mi ----
  IF v_s.proposed_curriculum_version_id IS NULL THEN
    v_k := v_k || jsonb_build_object('kod','mufredat','ad','Müfredat eşleşmesi geçerli','durum','hata','detay','Müfredat sürümü bağlı değil.');
    v_ned := v_ned || '["mufredat"]'::jsonb;
  ELSE
    SELECT * INTO v_cv FROM public.curriculum_versions WHERE id = v_s.proposed_curriculum_version_id;
    IF NOT FOUND OR NOT coalesce(v_cv.is_active, false) THEN
      v_k := v_k || jsonb_build_object('kod','mufredat','ad','Müfredat eşleşmesi geçerli','durum','hata','detay','Müfredat sürümü bulunamadı veya aktif değil.');
      v_ned := v_ned || '["mufredat"]'::jsonb;
    ELSIF v_topic.id IS NOT NULL AND v_cv.id IS DISTINCT FROM v_topic.curriculum_version_id THEN
      v_k := v_k || jsonb_build_object('kod','mufredat','ad','Müfredat eşleşmesi geçerli','durum','hata',
        'detay','Konu, bağlı müfredat sürümüne ait değil.');
      v_ned := v_ned || '["mufredat"]'::jsonb;
    ELSE
      v_k := v_k || jsonb_build_object('kod','mufredat','ad','Müfredat eşleşmesi geçerli','durum','gecti','detay',NULL);
    END IF;
  END IF;

  -- ---- 9) Hedef kasa doğru mu ----
  v_tv := nullif(v_s.metadata ->> 'target_vault_id', '');
  IF v_tv IS NULL THEN
    v_k := v_k || jsonb_build_object('kod','hedef_kasa','ad','Hedef kasa doğru','durum','uyari',
      'detay','Hedef kasa bağlı değil; yerleşimde 178 sunucu tarafında çözecek.');
  ELSIF v_tv !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_k := v_k || jsonb_build_object('kod','hedef_kasa','ad','Hedef kasa doğru','durum','hata','detay','Hedef kasa kimliği bozuk.');
    v_ned := v_ned || '["hedef_kasa"]'::jsonb;
  ELSE
    v_tv_uuid := v_tv::uuid;
    SELECT * INTO v_vault FROM public.question_vaults WHERE id = v_tv_uuid;
    IF NOT FOUND THEN
      v_k := v_k || jsonb_build_object('kod','hedef_kasa','ad','Hedef kasa doğru','durum','hata','detay','Hedef kasa kaydı bulunamadı.');
      v_ned := v_ned || '["hedef_kasa"]'::jsonb;
    ELSIF NOT coalesce(v_vault.is_active, false) THEN
      v_k := v_k || jsonb_build_object('kod','hedef_kasa','ad','Hedef kasa doğru','durum','hata','detay','Hedef kasa pasif.');
      v_ned := v_ned || '["hedef_kasa"]'::jsonb;
    ELSIF v_vault.subject_id IS DISTINCT FROM v_s.subject_id
       OR v_vault.grade_level IS DISTINCT FROM v_s.grade_level THEN
      v_k := v_k || jsonb_build_object('kod','hedef_kasa','ad','Hedef kasa doğru','durum','hata',
        'detay','Hedef kasa ders/sınıf eşlemesiyle çelişiyor.');
      v_ned := v_ned || '["hedef_kasa"]'::jsonb;
    ELSIF v_s.proposed_difficulty IS NOT NULL AND v_vault.difficulty_level IS NOT NULL
      AND v_vault.difficulty_level <> 'mixed' AND v_vault.difficulty_level <> v_s.proposed_difficulty THEN
      v_k := v_k || jsonb_build_object('kod','hedef_kasa','ad','Hedef kasa doğru','durum','hata',
        'detay','Zorluk hedef kasayla uyumsuz: ' || v_s.proposed_difficulty || ' ≠ ' || v_vault.difficulty_level);
      v_ned := v_ned || '["hedef_kasa"]'::jsonb;
    ELSE
      v_k := v_k || jsonb_build_object('kod','hedef_kasa','ad','Hedef kasa doğru','durum','gecti','detay',NULL);
    END IF;
  END IF;

  -- ---- 10) Soru daha önce kaydedilmiş mi (normalize hash) ----
  -- Ders+sınıf alt kümesinde tam normalize eşleşme; model çağrısı yok.
  v_norm_if := md5(coalesce(v_kok,'') || '|' || coalesce(v_a,'') || '|' || coalesce(v_b,'')
                   || '|' || coalesce(v_c,'') || '|' || coalesce(v_d,'') || '|' || coalesce(v_e,''));
  SELECT EXISTS (
    SELECT 1 FROM public.ai_question_staging o
     WHERE o.id <> v_s.id
       AND o.staging_status NOT IN ('rejected')
       AND o.subject_id = v_s.subject_id
       AND o.grade_level = v_s.grade_level
       AND md5(
             coalesce(private.hizli_norm_metin(o.question_text),'') || '|' ||
             coalesce(private.hizli_norm_secenek(o.option_a),'')  || '|' ||
             coalesce(private.hizli_norm_secenek(o.option_b),'')  || '|' ||
             coalesce(private.hizli_norm_secenek(o.option_c),'')  || '|' ||
             coalesce(private.hizli_norm_secenek(o.option_d),'')  || '|' ||
             coalesce(private.hizli_norm_secenek(o.option_e),'')
           ) = v_norm_if
  ) OR EXISTS (
    SELECT 1 FROM public.questions q
     WHERE q.subject_id = v_s.subject_id
       AND q.grade_level = v_s.grade_level
       AND md5(
             coalesce(private.hizli_norm_metin(q.question_text),'') || '|' ||
             coalesce(private.hizli_norm_secenek(q.option_a),'')  || '|' ||
             coalesce(private.hizli_norm_secenek(q.option_b),'')  || '|' ||
             coalesce(private.hizli_norm_secenek(q.option_c),'')  || '|' ||
             coalesce(private.hizli_norm_secenek(q.option_d),'')  || '|' ||
             coalesce(private.hizli_norm_secenek(q.option_e),'')
           ) = v_norm_if
  ) INTO v_muk;
  IF v_muk THEN
    v_k := v_k || jsonb_build_object('kod','mukerrer','ad','Soru daha önce kaydedilmemiş','durum','hata',
      'detay','Birebir aynı soru sistemde mevcut.');
    v_ned := v_ned || '["mukerrer"]'::jsonb;
  ELSE
    v_k := v_k || jsonb_build_object('kod','mukerrer','ad','Soru daha önce kaydedilmemiş','durum','gecti','detay',NULL);
  END IF;

  -- ---- 10b) Benzerlik skoru (üretici meta verisi varsa; model çağrısı yok) ----
  IF v_s.metadata ->> 'highest_similarity_score' ~ '^[0-9]+([.][0-9]+)?$' THEN
    v_ben := (v_s.metadata ->> 'highest_similarity_score')::numeric;
    IF v_ben >= 0.60 THEN
      v_k := v_k || jsonb_build_object('kod','benzerlik','ad','Benzerlik skoru kabul edilebilir','durum','hata',
        'detay','Özgünlük benzerliği yüksek: ' || v_ben);
      v_ned := v_ned || '["benzerlik"]'::jsonb;
    ELSIF v_ben < 0 THEN
      v_k := v_k || jsonb_build_object('kod','benzerlik','ad','Benzerlik skoru kabul edilebilir','durum','uyari',
        'detay','Benzerlik skoru geçersiz (' || v_ben || ').');
    ELSE
      v_k := v_k || jsonb_build_object('kod','benzerlik','ad','Benzerlik skoru kabul edilebilir','durum','gecti','detay',NULL);
    END IF;
  ELSE
    v_k := v_k || jsonb_build_object('kod','benzerlik','ad','Benzerlik skoru kabul edilebilir','durum','uyari',
      'detay','Üretici benzerlik skoru yok; yalnız birebir hash kontrolü yapıldı.');
  END IF;

  -- ---- 11) Zorunlu alanlar eksiksiz mi ----
  IF v_kok IS NULL THEN v_eksik := v_eksik || 'soru kökü, '; END IF;
  IF v_sec_bos <> '' THEN v_eksik := v_eksik || 'seçenekler (' || btrim(v_sec_bos, ',') || '), '; END IF;
  IF v_s.proposed_correct_answer IS NULL THEN v_eksik := v_eksik || 'cevap anahtarı, '; END IF;
  IF v_s.subject_id IS NULL THEN v_eksik := v_eksik || 'ders, '; END IF;
  IF v_s.grade_level IS NULL THEN v_eksik := v_eksik || 'sınıf, '; END IF;
  IF v_s.proposed_topic_id IS NULL THEN v_eksik := v_eksik || 'konu, '; END IF;
  IF nullif(trim(coalesce(v_s.proposed_difficulty,'')), '') IS NULL THEN v_eksik := v_eksik || 'zorluk, '; END IF;
  IF v_eksik <> '' THEN
    v_k := v_k || jsonb_build_object('kod','zorunlu_alanlar','ad','Zorunlu alanlar eksiksiz','durum','hata',
      'detay','Eksik: ' || btrim(v_eksik, ', '));
    v_ned := v_ned || '["zorunlu_alanlar"]'::jsonb;
  ELSE
    v_k := v_k || jsonb_build_object('kod','zorunlu_alanlar','ad','Zorunlu alanlar eksiksiz','durum','gecti','detay',NULL);
  END IF;

  -- ---- Karar ----
  IF jsonb_path_exists(v_k, '$[*] ? (@.durum == "hata")') THEN
    v_durum := 'karantina';
  ELSIF jsonb_array_length(v_duz) > 0 THEN
    v_durum := 'duzeltilerek_gecmis';
  ELSE
    v_durum := 'gecmis';
  END IF;

  RETURN jsonb_build_object(
    'durum', v_durum,
    'kontroller', v_k,
    'otomatik_duzeltmeler', v_duz,
    'karantina_nedenleri', v_ned,
    'duzeltilmis', jsonb_build_object(
      'question_text', v_kok,
      'option_a', v_a, 'option_b', v_b, 'option_c', v_c,
      'option_d', v_d, 'option_e', v_e
    )
  );
END;
$fn$;

REVOKE ALL ON FUNCTION private.hizli_denetim_kontrol(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.hizli_denetim_kontrol(uuid) TO service_role;

-- ------------------------------------------------------------
-- §5) Çalıştırıcı RPC (senkron, model çağrısız).
--     Kapsamlı denetim korumaları:
--       * pending/running gate görevi olan aday ATLANIR
--         (canlı 6.088'lik denetime dokunmaz),
--       * akademik kapı kaydı (answer/curriculum/quality run) olan
--         aday ATLANIR (kapsamlı süreci karıştırılmaz),
--       * promoted/rejected kapalıdır; geçerli hızlı kaydı olan
--         aday idempotent atlanır.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_hizli_denetim_toplu(
  p_staging_ids  uuid[],
  p_operator_id  uuid,
  p_kaynak       text DEFAULT 'panel'
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO ''
SET statement_timeout TO '10min'
AS $fn$
DECLARE
  r        record;
  v_s      record;
  v_res    jsonb;
  v_fix    jsonb;
  v_hash   text;
  v_gecen integer := 0; v_duzelen integer := 0;
  v_kara   integer := 0; v_atla integer := 0;
  v_satir  jsonb := '[]'::jsonb;
  v_kayit  uuid;
  v_eski   text;
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required.';
  END IF;
  IF p_operator_id IS NULL THEN
    RAISE EXCEPTION 'Operatör kimliği zorunludur.';
  END IF;
  IF coalesce(array_length(p_staging_ids, 1), 0) = 0 THEN
    RAISE EXCEPTION 'En az bir aday seçilmelidir.';
  END IF;
  v_eski := current_setting('request.jwt.claims', true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', p_operator_id, 'role', 'service_role')::text, true);

  FOR r IN
    SELECT s.id FROM public.ai_question_staging s
     WHERE s.id = ANY (p_staging_ids)
     ORDER BY s.id
    FOR UPDATE OF s
  LOOP
    SELECT * INTO v_s FROM public.ai_question_staging WHERE id = r.id;

    -- a) Kapalı adaylar
    IF v_s.staging_status IN ('promoted', 'rejected') THEN
      v_atla := v_atla + 1;
      v_satir := v_satir || jsonb_build_object('staging_question_id', v_s.id, 'sonuc', 'atlandi',
        'neden', 'kapali-aday', 'durum', v_s.staging_status);
      CONTINUE;
    END IF;

    -- b) Kapsamlı denetim koruması: aktif görev veya akademik kapı kaydı
    IF EXISTS (
      SELECT 1 FROM public.admin_bulk_gate_tasks t
       WHERE t.staging_question_id = v_s.id AND t.status IN ('pending', 'running')
    ) THEN
      v_atla := v_atla + 1;
      v_satir := v_satir || jsonb_build_object('staging_question_id', v_s.id, 'sonuc', 'atlandi',
        'neden', 'kapsamli-denetim-surduruluyor', 'durum', v_s.staging_status);
      CONTINUE;
    END IF;
    IF EXISTS (SELECT 1 FROM public.ai_answer_verification_runs  WHERE staging_question_id = v_s.id)
       OR EXISTS (SELECT 1 FROM public.ai_curriculum_fit_runs    WHERE staging_question_id = v_s.id)
       OR EXISTS (SELECT 1 FROM public.ai_question_quality_runs  WHERE staging_question_id = v_s.id) THEN
      v_atla := v_atla + 1;
      v_satir := v_satir || jsonb_build_object('staging_question_id', v_s.id, 'sonuc', 'atlandi',
        'neden', 'akademik-kapilar-mevcut', 'durum', v_s.staging_status);
      CONTINUE;
    END IF;

    -- c) Idempotens: geçerli geçen kayıt + içerik değişmedi
    v_hash := private.hizli_icerik_hashi(v_s.id);
    IF v_s.staging_status = 'quick_approved' AND EXISTS (
      SELECT 1 FROM public.hizli_denetim_kayitlari h
       WHERE h.staging_question_id = v_s.id
         AND h.durum IN ('gecmis', 'duzeltilerek_gecmis')
         AND h.icerik_hasha = v_hash
    ) THEN
      v_atla := v_atla + 1;
      v_satir := v_satir || jsonb_build_object('staging_question_id', v_s.id, 'sonuc', 'atlandi',
        'neden', 'zaten-hizli-gecti', 'durum', v_s.staging_status);
      CONTINUE;
    END IF;

    -- d) Kontrol motoru + otomatik düzeltme (188 bayrağı ile)
    v_res := private.hizli_denetim_kontrol(v_s.id);
    v_fix := v_res -> 'duzeltilmis';

    PERFORM set_config('app.otomatik_duzeltme', 'on', true);
    UPDATE public.ai_question_staging s
       SET question_text  = CASE WHEN jsonb_array_length(v_res -> 'otomatik_duzeltmeler') > 0
                                 THEN (v_fix ->> 'question_text') ELSE s.question_text END,
           option_a = CASE WHEN jsonb_array_length(v_res -> 'otomatik_duzeltmeler') > 0 THEN (v_fix ->> 'option_a') ELSE s.option_a END,
           option_b = CASE WHEN jsonb_array_length(v_res -> 'otomatik_duzeltmeler') > 0 THEN (v_fix ->> 'option_b') ELSE s.option_b END,
           option_c = CASE WHEN jsonb_array_length(v_res -> 'otomatik_duzeltmeler') > 0 THEN (v_fix ->> 'option_c') ELSE s.option_c END,
           option_d = CASE WHEN jsonb_array_length(v_res -> 'otomatik_duzeltmeler') > 0 THEN (v_fix ->> 'option_d') ELSE s.option_d END,
           option_e = CASE WHEN jsonb_array_length(v_res -> 'otomatik_duzeltmeler') > 0 THEN (v_fix ->> 'option_e') ELSE s.option_e END,
           staging_status = CASE WHEN v_res ->> 'durum' = 'karantina'
                                 THEN 'quick_karantina' ELSE 'quick_approved' END,
           metadata = coalesce(s.metadata, '{}'::jsonb) || jsonb_build_object(
             'hizli_denetim', jsonb_build_object(
               'tur', 'hizli',
               'durum', v_res ->> 'durum',
               'kontrol_sayisi', jsonb_array_length(v_res -> 'kontroller'),
               'duzeltme_sayisi', jsonb_array_length(v_res -> 'otomatik_duzeltmeler'),
               'zaman', to_char(now(), 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
             ))
     WHERE s.id = v_s.id;
    PERFORM set_config('app.otomatik_duzeltme', 'off', true);

    -- e) Aday geçmişi kaydı (denetim türü + gerçekleştirilen kontroller)
    v_hash := private.hizli_icerik_hashi(v_s.id);
    INSERT INTO public.hizli_denetim_kayitlari (
      staging_question_id, denetim_turu, durum, kontroller,
      otomatik_duzeltmeler, karantina_nedenleri, icerik_hasha, kaynak, calistiran
    ) VALUES (
      v_s.id, 'hizli', v_res ->> 'durum', v_res -> 'kontroller',
      v_res -> 'otomatik_duzeltmeler', v_res -> 'karantina_nedenleri',
      v_hash, coalesce(p_kaynak, 'panel'), p_operator_id
    ) RETURNING id INTO v_kayit;

    IF v_res ->> 'durum' = 'karantina' THEN
      v_kara := v_kara + 1;
      v_satir := v_satir || jsonb_build_object('staging_question_id', v_s.id, 'sonuc', 'karantina',
        'kayit_id', v_kayit, 'nedenler', v_res -> 'karantina_nedenleri');
    ELSIF v_res ->> 'durum' = 'duzeltilerek_gecmis' THEN
      v_duzelen := v_duzelen + 1;
      v_satir := v_satir || jsonb_build_object('staging_question_id', v_s.id, 'sonuc', 'duzeltilerek_gecmis',
        'kayit_id', v_kayit);
    ELSE
      v_gecen := v_gecen + 1;
      v_satir := v_satir || jsonb_build_object('staging_question_id', v_s.id, 'sonuc', 'gecmis',
        'kayit_id', v_kayit);
    END IF;
  END LOOP;

  PERFORM set_config('request.jwt.claims', coalesce(v_eski, '{}'), true);
  RETURN jsonb_build_object(
    'toplam', coalesce(array_length(p_staging_ids, 1), 0),
    'gecen', v_gecen,
    'duzeltilerek_gecen', v_duzelen,
    'karantina', v_kara,
    'atlanan', v_atla,
    'satirlar', v_satir
  );
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('request.jwt.claims', coalesce(v_eski, '{}'), true);
  RAISE;
END;
$fn$;

REVOKE ALL ON FUNCTION public.admin_hizli_denetim_toplu(uuid[], uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_hizli_denetim_toplu(uuid[], uuid, text) TO service_role;

-- ------------------------------------------------------------
-- §6) Aday geçmişi okuma RPC'si (aday detay sayfası için).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_hizli_denetim_gecmisi(p_staging_question_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO ''
AS $fn$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', h.id,
    'denetim_turu', h.denetim_turu,
    'durum', h.durum,
    'kontroller', h.kontroller,
    'otomatik_duzeltmeler', h.otomatik_duzeltmeler,
    'karantina_nedenleri', h.karantina_nedenleri,
    'created_at', h.created_at
  ) ORDER BY h.created_at DESC), '[]'::jsonb)
  FROM (
    SELECT * FROM public.hizli_denetim_kayitlari
     WHERE staging_question_id = p_staging_question_id
     ORDER BY created_at DESC
     LIMIT 20
  ) h;
$fn$;

REVOKE ALL ON FUNCTION public.admin_hizli_denetim_gecmisi(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_hizli_denetim_gecmisi(uuid) TO service_role;

-- ------------------------------------------------------------
-- §7) Panel gruplaması (133 classify) — yalnız hızlı durumlar için
--     EK dal. Kapsamlı adayların karar tablosu AYNEN korunur.
--     quick_approved  → ready_for_approval (operatör toplu onayı
--                       ve kasa aktarımı mevcut mekanizmadan yürür)
--     quick_karantina → needs_fix (mevcut karantina grubu)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.bulk_gate_classify(p_row jsonb)
RETURNS text
LANGUAGE plpgsql IMMUTABLE
SET search_path TO ''
AS $fn$
DECLARE
  v_gates jsonb;
  v_bulk jsonb;
  v_readiness jsonb;
BEGIN
  v_gates := COALESCE(p_row -> 'gates', '{}'::jsonb);
  v_bulk := COALESCE(p_row -> 'bulk', '{}'::jsonb);
  v_readiness := COALESCE(p_row -> 'readiness', '{}'::jsonb);

  -- 1) Teknik hata (başarısız VEYA deneme hakkı dolmuş 'skipped')
  IF COALESCE((v_bulk ->> 'failed')::integer, 0) > 0
     OR COALESCE((v_bulk ->> 'skipped')::integer, 0) > 0
  THEN
    RETURN 'technical_error';
  END IF;

  -- 2) Karar kapanmış (190: promoted'un sıfırlanmış kapıları 'waiting'
  --    sayılır; içerik değişimi sonrası yeniden denetim yolu açılır.)
  IF (p_row ->> 'staging_status') = 'rejected' THEN
    RETURN 'closed';
  END IF;
  IF (p_row ->> 'staging_status') = 'promoted' THEN
    IF coalesce(v_gates -> 'answer' ->> 'status', '') LIKE 'waiting_%'
       OR coalesce(v_gates -> 'curriculum' ->> 'status', '') LIKE 'waiting_%'
       OR coalesce(v_gates -> 'quality' ->> 'status', '') LIKE 'waiting_%'
    THEN
      RETURN 'waiting';
    END IF;
    RETURN 'closed';
  END IF;

  -- 2.5) 195 Hızlı denetim kararları (yalnız quick_* durumları;
  --      kapsamlı adaylar bu dala asla giremez.)
  IF (p_row ->> 'staging_status') = 'quick_karantina' THEN
    RETURN 'needs_fix';
  END IF;
  IF (p_row ->> 'staging_status') = 'quick_approved' THEN
    RETURN 'ready_for_approval';
  END IF;

  -- 3) Denetim sürüyor (görev veya insan değerlendirmesi açık)
  IF COALESCE((v_bulk ->> 'pending')::integer, 0) > 0
     OR COALESCE((v_bulk ->> 'running')::integer, 0) > 0
  THEN
    RETURN 'running';
  END IF;

  -- 4) Kapılardan biri kapandı → karantina
  IF coalesce(v_gates -> 'answer' ->> 'status', '') IN ('needs_revision','failed','consensus_failed')
     OR coalesce(v_gates -> 'curriculum' ->> 'status', '') IN ('needs_revision','failed','curriculum_mismatch')
     OR coalesce(v_gates -> 'quality' ->> 'status', '') IN ('needs_revision','failed','language_problem','quality_problem')
     OR coalesce(v_readiness ->> 'status', '') IN ('blocked','rejected')
  THEN
    RETURN 'needs_fix';
  END IF;

  -- 5) Hiç kapı yoksa veya bekleyen kapı varsa → denetim bekliyor
  IF v_gates -> 'answer' IS NULL
     AND v_gates -> 'curriculum' IS NULL
     AND v_gates -> 'quality' IS NULL
     AND (v_readiness ->> 'status') IS NULL
  THEN
    RETURN 'waiting';
  END IF;

  -- 6) Geçerli onay bekleyen insan değerlendirmesi (readiness değil)
  IF (p_row ->> 'human_final_review_status') = 'pending' THEN
    RETURN 'human_pending';
  END IF;

  -- 7) Kapılar kapandı, readiness tam → onay bekliyor
  IF coalesce(v_gates -> 'answer' ->> 'status', '') = 'verified'
     AND coalesce(v_gates -> 'curriculum' ->> 'status', '') = 'verified'
     AND coalesce(v_gates -> 'quality' ->> 'status', '') = 'verified'
     AND COALESCE((p_row -> 'readiness' ->> 'score')::numeric, 0) = 1
  THEN
    RETURN 'ready_for_approval';
  END IF;

  -- 8) Karma ara durum (kısmi kapılar vb.) → denetim bekliyor
  RETURN 'waiting';
END;
$fn$;

-- ------------------------------------------------------------
-- §8) Operatör nihai onayı (promote) — 195 ek dalları.
--     Taban: akrev canlı çalışan fonksiyon tanımı
--     (pg_get_functiondef); yalnız P1–P4 ekleri yapılmıştır.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.review_and_promote_ai_question(p_staging_question_id uuid, p_decision text, p_review_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user_id uuid;

  v_staging public.ai_question_staging%ROWTYPE;
  v_readiness public.ai_question_readiness_runs%ROWTYPE;

  v_question_id uuid;
  v_question_code text;

  v_review_id uuid;
  v_audit_id uuid;

  -- M1
  v_blockers jsonb;

  -- M2
  v_latest_review public.ai_question_final_reviews%ROWTYPE;

  v_commercial_allowed boolean := false;
  -- 195 HIZLI DENETIM: gecerli hizli-denetim kaydi 5 akademik
  -- kapinin yoklugunu ikame eder (operatör toplu nihai onayi).
  v_hizli_gecer boolean := false;
  v_hizli_kayit_id uuid;
BEGIN

  -- =======================================================
  -- HUMAN AUTHENTICATION ONLY
  -- =======================================================

  v_user_id := auth.uid();


  IF v_user_id IS NULL THEN
    RAISE EXCEPTION
      'Human authentication required.';
  END IF;


  IF NOT (
    private.current_user_has_admin_permission(
      'questions.approve'
    )
    OR
    private.current_user_has_admin_permission(
      'ai.manage'
    )
  )
  THEN
    RAISE EXCEPTION
      'Question approval permission required.';
  END IF;


  IF p_decision NOT IN (
    'approve',
    'request_changes',
    'reject'
  )
  THEN
    RAISE EXCEPTION
      'Invalid final review decision.';
  END IF;


  -- =======================================================
  -- STAGING QUESTION
  -- =======================================================

  SELECT *
  INTO v_staging
  FROM public.ai_question_staging s
  WHERE s.id = p_staging_question_id
  FOR UPDATE;


  IF NOT FOUND THEN
    RAISE EXCEPTION
      'Staging question not found.';
  END IF;


  IF v_staging.staging_status = 'promoted' THEN

    RETURN jsonb_build_object(
      'status',
      'already_promoted',

      'staging_question_id',
      v_staging.id,

      'question_id',
      v_staging.final_question_id
    );

  END IF;


  IF v_staging.staging_status = 'rejected' THEN
    RAISE EXCEPTION
      'Rejected staging question cannot be promoted.';
  END IF;


  -- =======================================================
  -- READINESS'I YENİDEN HESAPLA
  --
  -- Eski/stale bir readiness sonucuna güvenmiyoruz.
  -- =======================================================

  PERFORM private.evaluate_ai_question_readiness(
    p_staging_question_id
  );


  SELECT *
  INTO v_readiness
  FROM public.ai_question_readiness_runs r
  WHERE r.staging_question_id =
        p_staging_question_id
  FOR UPDATE;


  IF NOT FOUND THEN
    RAISE EXCEPTION
      'Final readiness evaluation not found.';
  END IF;


  -- =======================================================
  -- 195 HIZLI DENETIM: IKAME KONTROLU
  --
  -- Gecerli hizi-denetim kaydi: durum quick_approved, kayit ic
  --erik hash'i (E6 fensiyle ayni anahtar kumesi) ile birebir
  -- tutuyor ve readiness blocked/rejected degil. Yalniz bu
  -- durumda 5 akademik kapi ZORUNLULUGU ikame edilir; basarisiz
  -- dogrulama ve telif/ozgunluk blokajlari (M1) aynen gecerlidir.
  -- =======================================================

  SELECT h.id
  INTO v_hizli_kayit_id
  FROM public.hizli_denetim_kayitlari h
  WHERE h.staging_question_id =
        p_staging_question_id

    AND h.durum IN ('gecmis', 'duzeltilerek_gecmis')

    AND h.icerik_hasha =
        private.hizli_icerik_hashi(
          p_staging_question_id
        )

    AND v_staging.staging_status =
        'quick_approved'

    AND v_readiness.readiness_status NOT IN
        ('blocked', 'rejected')

  ORDER BY h.created_at DESC
  LIMIT 1;


  v_hizli_gecer := FOUND;


  -- =======================================================
  -- REQUEST CHANGES  (M2: idempotent)
  -- =======================================================

  IF p_decision = 'request_changes' THEN

    -- M2
    -- Bekleyen bir değişiklik talebi zaten varsa (en son karar
    -- request_changes VE staging hâlâ needs_review) aynı isteğin
    -- tekrarıdır: yeni denetim satırı yazılmaz, mevcut sonuç
    -- döndürülür.
    SELECT *
    INTO v_latest_review
    FROM public.ai_question_final_reviews fr
    WHERE fr.staging_question_id = v_staging.id
    ORDER BY fr.reviewed_at DESC, fr.id DESC
    LIMIT 1;

    IF v_latest_review.id IS NOT NULL
       AND v_latest_review.decision = 'request_changes'
       AND v_staging.staging_status = 'needs_review'
    THEN

      RETURN jsonb_build_object(
        'status',
        'changes_requested',

        'final_review_id',
        v_latest_review.id,

        'staging_question_id',
        v_staging.id,

        'production_publication',
        false,

        'idempotent_replay',
        true
      );

    END IF;


    INSERT INTO public.ai_question_final_reviews (
      staging_question_id,
      readiness_run_id,
      decision,
      review_notes,
      reviewed_by,
      metadata
    )
    VALUES (
      v_staging.id,
      v_readiness.id,
      'request_changes',
      NULLIF(btrim(p_review_notes), ''),
      v_user_id,

      jsonb_build_object(
        'readiness_status',
        v_readiness.readiness_status,
        'readiness_score',
        v_readiness.readiness_score
      )
    )
    RETURNING id
    INTO v_review_id;


    UPDATE public.ai_question_staging
    SET
      staging_status = 'needs_review',

      metadata =
        metadata
        || jsonb_build_object(
             'human_final_review_status',
             'request_changes',

             'human_final_review_id',
             v_review_id,

             'automatic_publication_allowed',
             false
           )

    WHERE id = v_staging.id;


    -- M3
    INSERT INTO public.admin_audit_log (
      actor_user_id,
      action_code,
      entity_type,
      entity_id,
      before_data,
      after_data
    )
    VALUES (
      v_user_id,
      'staging_question.request_changes',
      'staging_question',
      v_staging.id,

      jsonb_build_object(
        'staging_status', v_staging.staging_status,
        'automatic_publication_allowed', false
      ),

      jsonb_build_object(
        'decision', 'request_changes',
        'final_review_id', v_review_id,
        'readiness_run_id', v_readiness.id,
        'readiness_status', v_readiness.readiness_status,
        'readiness_score', v_readiness.readiness_score,
        'review_notes', NULLIF(btrim(p_review_notes), ''),
        'staging_status', 'needs_review',
        'question_id', v_staging.final_question_id,
        'is_active', false,
        'student_visible', false,
        'production_publication', false,
        'automatic_publication_allowed', false
      )
    )
    RETURNING id
    INTO v_audit_id;


    -- M4b
    PERFORM private.sync_candidate_batch_review_summary(
      v_staging.id
    );


    RETURN jsonb_build_object(
      'status',
      'changes_requested',

      'final_review_id',
      v_review_id,

      'audit_id',
      v_audit_id,

      'staging_question_id',
      v_staging.id,

      'production_publication',
      false
    );

  END IF;


  -- =======================================================
  -- REJECT
  -- =======================================================

  IF p_decision = 'reject' THEN

    INSERT INTO public.ai_question_final_reviews (
      staging_question_id,
      readiness_run_id,
      decision,
      review_notes,
      reviewed_by,
      metadata
    )
    VALUES (
      v_staging.id,
      v_readiness.id,
      'reject',
      NULLIF(btrim(p_review_notes), ''),
      v_user_id,

      jsonb_build_object(
        'readiness_status',
        v_readiness.readiness_status,
        'readiness_score',
        v_readiness.readiness_score
      )
    )
    RETURNING id
    INTO v_review_id;


    UPDATE public.ai_question_staging
    SET
      staging_status = 'rejected',

      commercial_use_allowed = false,

      metadata =
        metadata
        || jsonb_build_object(
             'human_final_review_status',
             'rejected',

             'human_final_review_id',
             v_review_id,

             'automatic_publication_allowed',
             false
           )

    WHERE id = v_staging.id;


    INSERT INTO public.ai_validation_results (
      staging_question_id,
      ai_job_id,

      validator_type,
      validation_type,

      result,

      reviewed_by,

      summary,
      details
    )
    VALUES (
      v_staging.id,
      v_staging.ai_job_id,

      'human',
      'overall',

      'fail',

      v_user_id,

      'Question rejected during final human review.',

      jsonb_build_object(
        'final_review_id',
        v_review_id,

        'readiness_run_id',
        v_readiness.id
      )
    );


    -- M3
    INSERT INTO public.admin_audit_log (
      actor_user_id,
      action_code,
      entity_type,
      entity_id,
      before_data,
      after_data
    )
    VALUES (
      v_user_id,
      'staging_question.reject',
      'staging_question',
      v_staging.id,

      jsonb_build_object(
        'staging_status', v_staging.staging_status,
        'commercial_use_allowed', v_staging.commercial_use_allowed,
        'automatic_publication_allowed', false
      ),

      jsonb_build_object(
        'decision', 'reject',
        'final_review_id', v_review_id,
        'readiness_run_id', v_readiness.id,
        'readiness_status', v_readiness.readiness_status,
        'readiness_score', v_readiness.readiness_score,
        'review_notes', NULLIF(btrim(p_review_notes), ''),
        'staging_status', 'rejected',
        'commercial_use_allowed', false,
        'question_id', v_staging.final_question_id,
        'is_active', false,
        'student_visible', false,
        'production_publication', false,
        'automatic_publication_allowed', false
      )
    )
    RETURNING id
    INTO v_audit_id;


    -- M4b
    PERFORM private.sync_candidate_batch_review_summary(
      v_staging.id
    );


    RETURN jsonb_build_object(
      'status',
      'rejected',

      'final_review_id',
      v_review_id,

      'audit_id',
      v_audit_id,

      'staging_question_id',
      v_staging.id,

      'production_publication',
      false
    );

  END IF;


  -- =======================================================
  -- APPROVE İÇİN READINESS ZORUNLULUĞU
  -- =======================================================

  -- 195 HIZLI DENETIM: gecerli hizi-denetim kaydi varsa 5
  -- akademik kapi zorunlulugu ikame edilir (yukaridaki ikame
  -- kontrolu). Kapsamli adaylar icin bu blok DEGISMEDEN uygulanir.
  IF NOT v_hizli_gecer THEN

  IF v_readiness.readiness_status <>
     'ready_for_human_review'
  THEN
    RAISE EXCEPTION
      'Question is not ready for final human approval. Current readiness status: %',
      v_readiness.readiness_status;
  END IF;


  IF v_readiness.readiness_score IS DISTINCT FROM 1.0000 THEN
    RAISE EXCEPTION
      'All mandatory AI quality gates must pass before promotion.';
  END IF;

  END IF;


  -- =======================================================
  -- M1: PROMOTION BLOKLAYICI KAPISI
  --
  -- 040'taki public.validate_question_promotion trigger'i
  -- question_promotion_requests tablosundadır ve bu fonksiyon
  -- questions'a doğrudan yazdığı için o kapılar burada
  -- UYGULANMAMAZDI. Eksik zorunlu doğrulama, fail doğrulama
  -- sonucu ve high/blocked telif-ozgunluk riski kontrolleri
  -- DOĞRU KAYNAKTAN ve promote ile AYNI TRANSACTION'da,
  -- HİÇBİR YAZMA YAPILMADAN ÖNCE burada uygulanır.
  --
  -- Fail-closed: herhangi bir bloklayıcı varsa hiçbir tablo
  -- yazılmadan hata fırlatılır.
  -- =======================================================

  v_blockers :=
    private.ai_question_promotion_blockers(
      p_staging_question_id
    );


  -- 195 HIZLI DENETIM: ikame gecerliyse yalniz
  -- "missing_verification_gate" gerekceleri kaldirilir; basarisiz
  -- dogrulama (failed_validation) ve telif/ozgunluk (copyright)
  -- blokajlari AYNEN gecerlidir.
  IF v_hizli_gecer THEN

    v_blockers := jsonb_set(
      v_blockers,
      '{blocking_reasons}',
      coalesce((
        SELECT jsonb_agg(b)
        FROM jsonb_array_elements(
          coalesce(
            v_blockers -> 'blocking_reasons',
            '[]'::jsonb
          )
        ) b
        WHERE coalesce(b ->> 'code', '') <>
          'missing_verification_gate'
      ), '[]'::jsonb),
      true
    );


    v_blockers := jsonb_set(
      v_blockers,
      '{can_promote}',
      to_jsonb(
        jsonb_array_length(
          coalesce(
            v_blockers -> 'blocking_reasons',
            '[]'::jsonb
          )
        ) = 0
      ),
      true
    );

  END IF;


  IF NOT COALESCE((v_blockers ->> 'can_promote')::boolean, false) THEN

    RAISE EXCEPTION
      'Question cannot be promoted: blocking promotion gates failed: %',
      v_blockers -> 'blocking_reasons';

  END IF;


  -- =======================================================
  -- SON DETERMINISTIC İÇERİK KONTROLLERİ
  -- =======================================================

  IF v_staging.grade_level IS NULL THEN
    RAISE EXCEPTION
      'Grade level is required.';
  END IF;


  IF v_staging.subject_id IS NULL THEN
    RAISE EXCEPTION
      'Subject is required.';
  END IF;


  IF NULLIF(
       btrim(v_staging.question_text),
       ''
     ) IS NULL
  THEN
    RAISE EXCEPTION
      'Question text is required.';
  END IF;


  IF v_staging.proposed_correct_answer
     NOT IN ('A', 'B', 'C', 'D', 'E')
  THEN
    RAISE EXCEPTION
      'A valid correct answer is required.';
  END IF;


  IF NULLIF(btrim(v_staging.option_a), '') IS NULL
     OR NULLIF(btrim(v_staging.option_b), '') IS NULL
     OR NULLIF(btrim(v_staging.option_c), '') IS NULL
     OR NULLIF(btrim(v_staging.option_d), '') IS NULL
  THEN
    RAISE EXCEPTION
      'At least options A, B, C and D are required.';
  END IF;


  -- =======================================================
  -- QUESTION CODE
  -- =======================================================

  IF NULLIF(
       btrim(v_staging.proposed_question_code),
       ''
     ) IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
       FROM public.questions q
       WHERE q.question_code =
             btrim(v_staging.proposed_question_code)
     )
  THEN

    v_question_code :=
      btrim(v_staging.proposed_question_code);

  ELSE

    -- UUID tabanlı deterministik ve benzersiz kod.
    v_question_code :=
      'AK-AI-'
      ||
      upper(
        replace(
          v_staging.id::text,
          '-',
          ''
        )
      );

  END IF;


  IF EXISTS (
    SELECT 1
    FROM public.questions q
    WHERE q.question_code =
          v_question_code
  )
  THEN
    RAISE EXCEPTION
      'Generated question code already exists.';
  END IF;


  -- =======================================================
  -- COMMERCIAL USE
  --
  -- Readiness ticari kullanım değildir.
  -- Yalnız clearance gerçekten approved ise aktarılır.
  -- =======================================================

  v_commercial_allowed :=
    (
      v_readiness.commercial_ready = true
      AND
      v_staging.commercial_use_allowed = true
    );


  -- =======================================================
  -- QUESTIONS TABLOSUNA PROMOTION
  --
  -- ÖNEMLİ:
  -- approval_status = approved
  -- is_active = false
  --
  -- Böylece soru bankasında bulunur fakat öğrenciye
  -- otomatik yayınlanmaz.
  -- =======================================================

  INSERT INTO public.questions (
    question_code,

    legacy_question_key,
    exam_track,

    grade_level,
    subject_id,

    legacy_taxonomy_id,

    question_text,

    option_a,
    option_b,
    option_c,
    option_d,
    option_e,

    correct_answer,

    difficulty,
    cognitive_type,
    quality_level,

    primary_question_type,
    secondary_question_type,

    is_new_generation,
    has_visual,

    estimated_solve_time_seconds,

    approval_status,
    is_active,

    ownership_status,
    license_status,

    commercial_use_allowed
  )
  VALUES (
    v_question_code,

    v_staging.legacy_question_key,
    v_staging.exam_track,

    v_staging.grade_level,
    v_staging.subject_id,

    v_staging.legacy_taxonomy_id,

    v_staging.question_text,

    v_staging.option_a,
    v_staging.option_b,
    v_staging.option_c,
    v_staging.option_d,
    v_staging.option_e,

    v_staging.proposed_correct_answer,

    v_staging.proposed_difficulty,
    v_staging.proposed_cognitive_type,
    v_staging.proposed_quality_level,

    v_staging.proposed_primary_question_type,
    v_staging.proposed_secondary_question_type,

    COALESCE(
      v_staging.proposed_is_new_generation,
      false
    ),

    COALESCE(
      v_staging.proposed_has_visual,
      false
    ),

    v_staging.proposed_solve_time_seconds,

    'approved',

    -- Kritik:
    -- İnsan approve etti diye öğrenciye hemen açma.
    false,

    CASE
      WHEN v_staging.staging_source = 'ai_generated'
           AND v_staging.ownership_status = 'unknown'
        THEN 'ai_original'

      ELSE v_staging.ownership_status
    END,

    v_staging.license_status,

    v_commercial_allowed
  )
  RETURNING id
  INTO v_question_id;


  -- =======================================================
  -- SOURCE LOCATION
  -- =======================================================

  IF v_staging.source_id IS NOT NULL THEN

    INSERT INTO public.question_source_locations (
      question_id,
      source_id,

      page_number,
      test_number,
      test_code,
      question_number,

      source_question_code,

      extraction_confidence
    )
    VALUES (
      v_question_id,
      v_staging.source_id,

      v_staging.source_page_number,
      v_staging.source_test_number,
      v_staging.source_test_code,
      v_staging.source_question_number,

      v_staging.proposed_question_code,

      v_staging.extraction_confidence
    )
    ON CONFLICT (
      question_id,
      source_id
    )
    DO NOTHING;

  END IF;


  -- =======================================================
  -- CURRICULUM MAPPING
  -- =======================================================

  IF v_staging.proposed_curriculum_version_id IS NOT NULL
     AND v_staging.proposed_topic_id IS NOT NULL
  THEN

    INSERT INTO public.question_curriculum_mappings (
      question_id,

      curriculum_version_id,

      topic_id,
      subtopic_id,

      mapping_source,

      confidence_score,

      review_status,

      reviewed_by,
      reviewed_at
    )
    VALUES (
      v_question_id,

      v_staging.proposed_curriculum_version_id,

      v_staging.proposed_topic_id,
      v_staging.proposed_subtopic_id,

      'ai',

      v_staging.classification_confidence,

      'approved',

      v_user_id,
      clock_timestamp()
    )
    ON CONFLICT DO NOTHING;

  END IF;


  -- =======================================================
  -- HUMAN REVIEW AUDIT
  -- =======================================================

  INSERT INTO public.ai_question_final_reviews (
    staging_question_id,
    readiness_run_id,

    decision,
    review_notes,

    reviewed_by,

    promoted_question_id,

    metadata
  )
  VALUES (
    v_staging.id,
    v_readiness.id,

    'approve',
    NULLIF(btrim(p_review_notes), ''),

    v_user_id,

    v_question_id,

    jsonb_build_object(
      'question_code',
      v_question_code,

      'is_active',
      false,

      'commercial_use_allowed',
      v_commercial_allowed,

      'readiness_score',
      v_readiness.readiness_score,

      'automatic_publication_allowed',
      false
    )
  )
  RETURNING id
  INTO v_review_id;


  -- =======================================================
  -- STAGING -> PROMOTED
  -- =======================================================

  UPDATE public.ai_question_staging
  SET
    staging_status = 'promoted',

    final_question_id =
      v_question_id,

    metadata =
      metadata
      || jsonb_build_object(
           'human_final_review_status',
           'approved',

           'human_final_review_id',
           v_review_id,

           'promoted_question_id',
           v_question_id,

           'promoted_question_code',
           v_question_code,

           'promoted_at',
           clock_timestamp(),

           'student_visible',
           false,

           'automatic_publication_allowed',
           false
         )

  WHERE id = v_staging.id;


  -- =======================================================
  -- REVIEW QUEUE KAPAT
  -- =======================================================

  UPDATE public.review_queue
  SET
    status = 'approved',

    decision_notes =
      COALESCE(
        NULLIF(btrim(p_review_notes), ''),
        'Final human approval completed.'
      ),

    resolved_at =
      clock_timestamp()

  WHERE entity_type =
        'staging_question'

    AND entity_id =
        v_staging.id

    AND reason_code =
        'final_ai_question_approval'

    AND status IN (
      'open',
      'assigned'
    );


  -- =======================================================
  -- HUMAN VALIDATION AUDIT
  -- =======================================================

  INSERT INTO public.ai_validation_results (
    staging_question_id,
    ai_job_id,

    validator_type,
    validation_type,

    result,
    score,

    reviewed_by,

    summary,
    details
  )
  VALUES (
    v_staging.id,
    v_staging.ai_job_id,

    'human',
    'overall',

    'pass',
    1.0000,

    v_user_id,

    'Final human approval completed and question promoted to the question bank.',

    jsonb_build_object(
      'final_review_id',
      v_review_id,

      'readiness_run_id',
      v_readiness.id,

      'question_id',
      v_question_id,

      'question_code',
      v_question_code,

      'question_is_active',
      false,

      'student_visible',
      false,

      'commercial_use_allowed',
      v_commercial_allowed,

      'automatic_publication_allowed',
      false
    )
  );


  -- =======================================================
  -- M3: ADMIN DENETİM KAYDI (atomik, aktörlü)
  -- =======================================================

  INSERT INTO public.admin_audit_log (
    actor_user_id,
    action_code,
    entity_type,
    entity_id,
    before_data,
    after_data
  )
  VALUES (
    v_user_id,
    'staging_question.approve',
    'staging_question',
    v_staging.id,

    jsonb_build_object(
      'staging_status', v_staging.staging_status,
      'final_question_id', v_staging.final_question_id,
      'automatic_publication_allowed', false
    ),

    jsonb_build_object(
      'decision', 'approve',
      'final_review_id', v_review_id,
      'readiness_run_id', v_readiness.id,
      'readiness_status', v_readiness.readiness_status,
      'readiness_score', v_readiness.readiness_score,
      'review_notes', NULLIF(btrim(p_review_notes), ''),
      'question_id', v_question_id,
      'question_code', v_question_code,
      'staging_status', 'promoted',
      'approval_status', 'approved',
      'is_active', false,
      'student_visible', false,
      'commercial_use_allowed', v_commercial_allowed,
      'production_publication', false,
      'automatic_publication_allowed', false
    )
  )
  RETURNING id
  INTO v_audit_id;


  -- =======================================================
  -- M4b: BATCH KARAR ÖZETİ SENKRONU
  -- =======================================================

  PERFORM private.sync_candidate_batch_review_summary(
    v_staging.id
  );


  -- =======================================================
  -- RESULT
  -- =======================================================

  RETURN jsonb_build_object(
    'status',
    'promoted',

    'final_review_id',
    v_review_id,

    'audit_id',
    v_audit_id,

    'staging_question_id',
    v_staging.id,

    'question_id',
    v_question_id,

    'question_code',
    v_question_code,

    'approval_status',
    'approved',

    'is_active',
    false,

    'student_visible',
    false,

    'commercial_use_allowed',
    v_commercial_allowed,

    'automatic_publication_allowed',
    false
  );

END;
$function$
;
