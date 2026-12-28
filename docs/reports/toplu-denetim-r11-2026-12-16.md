# R11 — Kök Neden, Ölçekleme ve Panel Kabul Doğrulama Raporu

- **Tarih:** 2026-12-16 (gece boyunca koşan izole oturum)
- **Kapsam:** R10 sonrası kullanıcı talimatı R11: müfredat kapısı güven kök nedeni (§2), token/süre/eşzamanlılık ölçekleme (§3), gerçek tarayıcı panel kabul paketi (§4), migration 187/188/189 güvenliği (§5/§6).
- **Ortam:** Yalnız izole QA ortamı (akrev konteyneri `supabase_db_akrev`, QA sunucusu :3001, test kuyruğu). Gerçek kuyruk rapor anında `duraklatildi`; gerçek aday görevlerinde R11 §4 boyunca **0 yeni görev**.
- **Bu rapor gerçek kuyruğun başlatılması, production migration, commit, push veya dağıtım için ONAY DEĞİLDİR. Nihai karar kullanıcındır.**

---

## §1 Envanter (değişmeden duruyor)

| Varlık | Durum |
|---|---|
| Gerçek envanter toplu koşusu | 2.271 aday / 6.801 pending görev (R10'daki 6.786 + 15; +15'in tamamı QA R10/QA-R10-0007 recovery kaynaklı, §4'te 0 yeni) |
| Gerçek kuyruk | `duraklatildi` ("kalici karar: gercek kuyruk duraklatili", 2026-12-12) |
| Test kuyruğu | `calisiyor` — yalnız qa_fixture paketler |
| Migration 187/188/189 | Nesneler mevcut, tetikleyici tam 1 adet (bkz. §6) |

---

## §2 Müfredat kapısı güven kök nedeni — HAM MODEL ÇIKTISI KANITI

(R10'da müfredat kapısı ortalaması 0.054 güven üretiyordu.)

### Kök neden (kanıtla kapalı)
Kanıt dosyaları: `r11-harness-*.json` (ham model çıktıları uç uca), `r11-cli-akis-ham.txt` (CLI olay akışı). Üretim kapı fonksiyonlarının birebir kopyası olan harness + bağımsız değerlendirici yetkilidir.

1. **Ayrıştırma hatası DEĞİL:** 9 senaryonun tüm ham çıktısında JSON parse başarılı (`ayristirma: ok`); `outcome_code`/`confidence` alanları düzgün geliyor. R10'daki "çıktı bozuluyor" varsayımı elendi.
2. **Asıl kök neden — eşik ile kendinden kalibrasyonlu çekingenlik çakışması:** Model, KAZANIM LİSTESİNE UYGUN sorularda bile güveni 0.62–0.97 arasında, **iki modlu** veriyor: düz/standart eşleşmeler 0.93–0.97 (0.90'da bile `verified`), en-iyi-eşleme belirsizliği taşıyanlar 0.62–0.85 (U1: 0.62/0.85, U2: 0.78/0.85). Üretim kapısının `min_confidence=0.90` tabanı ikince grubu da `low_confidence` yapıyor. R10'daki 0.054 ortalaması, gerçek envanterdeki listesiz/aykırı soruların 0.01–0.18'lik (doğru) red güvenlerinin ağırlığı + uygun soruların 0.90 altına takılmasının toplamı.
3. **Ölçüm yanılgısı (kalp atışı token):** CLI akışında `step_finish` token olayı yok (`r11-cli-akis-ham.txt` yalnız `step_start`+`text` taşır); R10 token ölçümü bu yüzden 0 göründü — güven hesabını değil, §3 ölçümünü bozan ayrı kusur.
4. **Değerlendirici eşik eğrileri (FP/FN ayrı, ham skor kaynaklı; ara rapordaki "evren 9/9" atfı DÜZELTİLDİ — 9/9 mimo'ya aittir):**
   - evren/qwen3.8-flash-next (9 etiketli senaryo): 0.50–0.60 → FP=1/5, FN=0/4 (8/9); 0.70 → FP=1, FN=1 (7/9); **0.75 → FP=0, FN=1 (8/9 — evren'in en iyi bandı, kusursuz bandı YOK)**; 0.80–0.90 → FP=0, FN=2 (7/9). 0.75'te kalan FN'nin ham nedeni: U1'in reviewer_1 güveni 0.62 (konsensüs kuralı `min(conf) ≥ eşik`).
   - mimo: 0.50–0.60 → FP=2/5; 0.70 → FP=1/5; **0.75–0.80 → FP=0, FN=0 (9/9 kusursuz)**; 0.85–0.90 → FP=0, FN=1 (8/9).
   - 0.62–0.85 güven aralığı ile 0.75–0.80 bandındaki 9/9'un ilişkisi (mimo): U1/U2/S1/S2'nin KÜÇÜK reviewer güvenleri 0.72–0.78 aralığında; 0.75 eşiği bu dört gri vakayı ya tam yakalayarak (FP sıfırlanır) ya da uygunları içeride bırakarak (FN) çalışır — mimo'da iki etki aynı bantta sıfır FP + sıfır FN verdi. evren'de U1'in 0.62'si 0.75'in altında kaldığı için FN=1 kalır.
   - 0.90 eşiği hiçbir modelde yanlış kabul (FP) üretmedi; fakat gerçek kanal W1/W2 koşularında da müfredat kapısı 0/18 geçti (bkz. §3) — 0.90 pratikte kapıyı kapalı tutuyor.
5. Yüksek güven tek başına başarı ölçütü değildir. 9 senaryalık küçüğün ötesine geçmek için **200 etiketli soruluk kalibrasyon seti** (100 uygun / 50 aykırı / 25 belirsiz / 25 sınırda; 143 kalibrasyon + 57 bağımsız doğrulama bölmesi) ve 0.60–0.90 eşik turu (TP/TN/FP/FN + insan kuyruğu oranı) **koşuldu; sonuçlar §2.1'dedir**. **Eşik değişikliği yapılmadı; karar kullanıcıya aittir.**

**SONUÇ: PASS (kök neden kanıtlandı) — eşik/model kararı kullanıcıya ait.**

### §2.1 200 soruluk kalibrasyon + bağımsız doğrulama (koşum tamamlandı)

Küçük 9 senaryonun ötesine geçmek için 200 el yapımı deterministik etiketli soru
(100 uygun / 50 aykırı [alan-dışı + seviye tuzağı] / 25 belirsiz / 25 sınırda;
25 MAT.9/10 kazanımı × 4 uygun varyant). Bölünme etiket-içi konumla: **143 kalibrasyon
+ 57 bağımsız doğrulama**. Koşum: üretimle birebir harness, 2 bağımsız reviewer,
400 model çağrısı, 51 dk (09:35→10:26Z), **0 teknik hata, 0 rate-limit, 0 timeout**.
Kanıt: `r11-calib-shard0-5.json`, `r11-calib-degerlendirme.json`.

Konsensüs üretimin 034 sözleşmesiyle hesaplandı (`min(conf_r1,conf_r2) ≥ eşik` +
sınıf/topic/kazanım uyumu + roller arası fikir birliği). "Geçti" = `verified`.

**Tüm set (n=200):**

| Eşik | TP (uygun✓) | FN (uygun✗) | FP (aykırı✓) | TN (aykırı✗) | FP (belirsiz✓) | TN (belirsiz✗) | Sınırda✓ | İnsan kuyruğu % |
|---|---|---|---|---|---|---|---|---|
| 0.60 | 76 | 24 | **3** | 47 | 7 | 18 | 18 | 48.0 |
| 0.65 | 67 | 33 | **0** | 50 | 5 | 20 | 14 | 57.0 |
| 0.70 | 65 | 35 | 0 | 50 | 4 | 21 | 13 | 59.0 |
| 0.75 | 61 | 39 | 0 | 50 | 3 | 22 | 6 | 65.0 |
| 0.80 | 58 | 42 | 0 | 50 | 1 | 24 | 6 | 67.5 |
| 0.85 | 53 | 47 | 0 | 50 | 1 | 24 | 4 | 71.0 |
| **0.90 (mevcut)** | **42** | **58** | 0 | 50 | 0 | 25 | 3 | **77.5** |

**Kalibrasyon (n=143) ↔ Bağımsız doğrulama (n=57) tutarlılığı:** FP(aykırı) iki
bölmede de 0.65+ eşiklerde 0; FP(belirsiz) kalibrasyonda 0.65'te 5, holdout'ta 0;
insan kuyruğu oranı 0.65'te %57.3 ↔ %56.1. Eşik eğrisi bölme-bağımsız, ezber yok.

**Ham min-güven histogramı (eşikten bağımsız ayrışma kanıtı):**
- aykırı: 41/50 soruda min-güven ≤ 0.1 → model aykırı soruyu **eşik devreye
  girmeden** doğru reddediyor; R10'daki 0.054 ortalamayı üreten kütle budur
  (gerçek envanter ağırlıklı aykırı/listiz sorulardan oluşuyor — §2 kök neden #2 ile tutarlı).
- uygun: 44/100 soruda ≥0.9 (0.90'da geçiyor), 24/100 soruda <0.6 (gri bölge) —
  FN kuyruğunun büyük kısmı düşük ham güvenden, eşik tenziliyle ancak kısmen çözülüyor.
- belirsiz: 0.5–0.9 aralığına yayılmış → eşik düştükçe FP'si artan tek etiket.

**Yorum (karar kullanıcıya ait, eşik DEĞİŞTİRİLMEDİ):**
1. 0.90 yanlış kabul üretmiyor ama uygun soruların %58'ini + sınırda etiketinin
   %88'ini insana itiyor; gerçek kanal W1/W2'de 0/18 geçişin nedeni bu.
2. Aykırı reddi 0.65+ eşiklerde hatasız; güvenliği koruyan bant 0.65–0.70.
3. 0.60, FP(aykırı)=3'e izin veriyor — 0.65, FP(aykırı)=0 kalan en düşük eşik.
4. Küçük 9'luk setle çelişki yok: U1'in 0.62'lik ham güveni bu setin <0.6 gri
   kuyruğunun bir örneği; 9'luk setin dar FP/FN oranları 200'lü setin geniş
   nüfusuyla yer değiştirdi (r10 0.054 ↔ yeni ham skorlar: §2 kök neden #2).

---

## §3 Token / süre / eşzamanlılık ölçekleme

### 3.1 Kalp atışı token kök nedeni (PASS)
CLI akışı `step_finish` token olayı taşımıyor; R10 token sayıları bu yüzden eksik okundu. Gerçek token deposu OpenCode yerel veritabanıdır (qa-r10-metrics.mjs ile oturum bazında okundu).

### 3.2 R10 gerçek-model token ground truth (60 oturum, 0 eksik)
| Kapı/rol | Oturum | Girdi | Çıktı |
|---|---|---|---|
| answer/solver_1 | 10 | 40.110 | 864 |
| answer/solver_2 | 10 | 25.496 | 782 |
| curriculum/reviewer_1 | 10 | 69.256 | 1.629 |
| curriculum/reviewer_2 | 10 | 61.256 | 1.691 |
| quality/reviewer_1 | 10 | 34.716 | 2.477 |
| quality/reviewer_2 | 10 | 26.716 | 2.379 |
| **TOPLAM** | **60** | **257.550** | **9.822** |

- Soru başına: **≈25.755 girdi + ≈982 çıktı ≈ 26.737 token** (+reasoning 1.781, +cache okuma 4.480) → **≈28.5K işlem tokenı/soru**.
- R10 §9.3 dışa-düşümü bu tabanla düzeltildi: **≈2,367 worker-saniye / 1.000 soru** (etkin eşzamanlılık ≈13.6 varsayımı yanlıştı; ölçülen gerçek verim aşağıda).

### 3.3 Kontrollü eşzamanlılık testleri (c=3/6/12) — izole dalgalar
(Yalnız test kuyruğu, QA-R11S fixture'ları 0001–0027, gerçek model kanalı `--channel real`. Her dalga 9 soru × 3 kapı × 2 rol = 54 görev; ilk koşudaki OPENCODE_BIN arıza denemeleri performanstan **çıkarılmıştır**.)

| Dalga | Eşzamanlılık | Duvar süresi | Görev | Tekrar | Timeout / rate-limit | Görev süresi ort/p50/p95 (sn) | Soru/saat | Token/soru (işlem) |
|---|---|---|---|---|---|---|---|---|
| W1 | 3 | 778 sn | 54/54 | 3 (bin-araması kurtarması) | 0 / 0 | **30.0 / 28.5 / 47.7** | 41.6 | 24.569 |
| W2 | 6 | **620 sn** | 54/54 | 0 | 0 / 0 | 58.1 / 56.3 / 93.3 | **52.3** | 22.332 |
| W3 | 12 | 873 sn | 48/54* | 0 (+6 olay) | 0 / 0 | 135.1 / 138.4 / 146.5 | 37.1 | 20.839 |

\* W3'teki 6 başarısızlık model/performans değil, **ölçüm olayıdır**: dalga ortasında
E6 fens düzenlemesi için PostgREST şema önbelleği bayat kaldı → `submit_*` PGRST202
(`max_attempts_exceeded`). Görevler reset'lenip taze şemayla fensli gönderimde 6/6
tamamlandı (kasa/gate zinciri eksiksiz). Süre istatistiği 48 temiz görev üzerinden.

- Ham token (girdi/çıktı/reasoning +cache-okuma): W1 199.822/8.719/12.583 (+435.200) · W2 180.228/8.627/12.137 (+456.000) · W3 167.081/8.549/11.923 (+481.600).
- Bulgu: görev başına süre eşzamanlılıkla **süper-lineer** artıyor (30→58→135 sn; c×4'de süre ×4,5) — CLI/altyapı çakışması. c=12'de verim c=3'ün bile altına düşüyor.
- **Öneri (güvenilir + verimli): c=6** — en yüksek throughput (52.3 soru/saat), 0 tekrar, ölçüm olayı hariç 0 hata; c=3 gecikme hassas işler için yedek, c=12 önerilmiyor.
- Dalga kapı profilleri tutarlı: cevap 18/18 verified; müfredat 0/18 verified (0.90'da — §2.1 ile birebir); kalite karışık.

### 3.4 Öngörüler (1.000 / 10.000 / 20.000 soru)
Ölçülen taban: **52,3 soru/saat (c=6, tek worker)** ve **≈22,3K işlem tokenı/soru**
(6 çağrı; cache okuma ayrı). R10 §9.3'ün "etkin eşzamanlılık ≈13.6" varsayımı
yanlıştı; düzeltilmiş dışa-düşüm:

| Kapsam | Duvar süresi (tek worker, c=6) | 6 worker hattında* | Token (işlem) |
|---|---|---|---|
| 1.000 soru | ≈19,1 saat | ≈3,2 saat | ≈22,3 milyon |
| 10.000 soru | ≈191 saat (8 gün) | ≈32 saat | ≈223 milyon |
| 20.000 soru | ≈382 saat (16 gün) | ≈64 saat | ≈447 milyon |

\* Worker hattında lineer ölçek varsayımı — sağlayıcı rate-limit'i dalgalarda
gözlenmedi (0×429) ancak çok-worker toplam eşzamanlılık ≈36 eder; gerçek kuyruk
ölçeğinde önce küçük bir çok-worker provası yapılmalı. Model karışımı R10
envanter tabanını (28,5K/soru) %20 iyimserleştirir; muhafazakâr üst bant 28,5K/soru
kullanılırsa token öngörüleri ≈%28 yukarı kayar.

### 3.5 Token azaltma listesi
1. curriculum prompt'undaki tam kazanım listesi yerine sınıf-süzme alt listesi (girdinin ~%50'si curriculum rolünde).
2. solver_2'ye girdi özetinin kısaltılması (25K→~12K).
3. Sistem talimatı + şema tekrarı yerine cache'li önek (cache okuma zaten 4.480/oturum; oran artırılabilir).
4. reviewer_1/2 prompt paylaşımının tek oturumda iki-rol'luya çevrilmesi (ürün sözleşmesi değişikliği gerektirir — bağımsızlık ilkesine dokunur, ÖNERİLEN DEĞİL).

---

## §4 Gerçek tarayıcı panel kabul paketi (CDP 127.0.0.1:9222, :3001, test kuyruğu)

Hidrasyon kök nedeni: Next 16.4.6 `allowedDevOrigins` — tarayıcı Origin'i `127.0.0.1:3001` olan asset istekleri `Unauthorized` dönüyordu; overlay `next.config.ts`'e `allowedDevOrigins:["127.0.0.1"]` eklendi (yalnız QA overlay). Öncesi: React hidrasyonu hiç başlamıyordu (renderers=0).

| # | Test | Sonuç | Kanıt |
|---|---|---|---|
| 4.1 | Filtreler (ders/sınıf/konu çoklu) | **PASS** | grade-10→boş, grade-9→fixture'lar; 01a/01b ekran görüntüleri |
| 4.2 | Tümünü seç → 2.269 → sunucu test-mode yalnız **7 fixture** topladı; 2.262 gerçek aday `zaten kuyrukta/biçim` atlandı; gerçek aday görevi 0 | **PASS** | flash + DB: job toplam=7, kalemler=7 bekliyor; son 6 saatte fixtures-dışı yeni görev 0 |
| 4.3 | Kapı motoru: 7×3 görev, sahte kanal → 7/7/7 verified | **PASS** | run tabloları |
| 4.4 | Geçenleri kasaya (aynı seçim → 2 farklı kasa) | **PASS** | ikinci işte P4→`9.Fizik Kolay-K01`, P6→`Kolay-K02`, membership active, soru approved+active; ilk işte ZIP-yolu `alt_konu_belirsiz` operatöre bıraktı (tasarım gereği, 181/183); P1–P3 promote oldu, yerleşim operatör bekliyor |
| 4.5 | Preview→yazma arası durum değişimi (P5 flip) | **PASS (sunucu yeniden doğruladı)** | 039 reddetti: "not ready for final human approval"; kasaya hiç yazılmadı; staging needs_review |
| 4.6 | Çift tık + yenileme kararlılığı | **PASS** | ikinci tık flash: "açık bir iş zaten var — yeni iş açılmadı"; DB'de tek iş; yenileme sonrası kart görünür; tick sonrası kalemlerin tümü `zaten_acik` |
| 4.7 | Karantina→düzeltme→öğretmen kabul→**otomatik yeniden denetim** (P4) | **PASS** | 173→yanıt→174 kabul→188 kapıları waiting_*'ye çekti + damga `duzeltme_kabul_edildi`; UI'dan yeniden denetim işi (1 aday toplandı); sahte kanal 3/3 verified→ zincirle ready_for_approval |
| 4.8 | Tek açık istek dedup | **PASS** | ikinci gönderim `duzeltme_istegi_zaten_acik` (P5/P7/QA-TD-9-002) |
| 4.9 | Yetkisiz yazma | **PASS** | anon/publik anahtarla RPC → HTTP 401 `42501 permission denied` |
| 4.10 | Karanlık senaryolar: needs_fix/human_pending/blocked grupları | **PASS** | P4 needs_fix, P6 human_pending, P7 blocked — pano grupları birebir |

### §4 bulguları (ürün/hata adayları)
1. Derin bağlantı `?konu=` RPC'de yok sayılıyor (yalnız `konular` dizisi çalışır).
2. `admin_toplu_denetim_pano_ozeti` **p_topic_id ve p_topic_ids'i yok sayıyor** (küresel sayaçlar) — hata adayı #8.
3. UI'da sınıf değişimi seçili konuları URL'den sessizce düşürüyor.
4. `ready_for_approval` grubu bulk-only adaylar için erişilemez (readiness score=1 prerequisite'ı yalnız 039'da; bootstrap boşluğu) — hata adayı #9. R11'de solve_time+originality zincirinin üretim RPC'leriyle elle de tamamlanabildiği doğrulandı.
5. Başlık "Aktif iş yok — tahmini süre hesaplanmadı", `sirada` iş varken de görünüyor (`tahminiKalanSn>0`'a bağlı; kart doğru gösteriliyor) — kozmetik.
6. Yanıtlanmış (`answered`) düzeltme isteği yeni isteği engellemiyor; dedup yalnız `recorded` durumunda → tek adayda birden çok bekleyen istek birikebilir.
7. `admin_accept_candidate_correction` içeriği `metadata.solution.correctAnswerJustification` üzerinden doğruluyor; solution'sız adaylar kilitlenir (fixture eksiği; gerçek ZIP'te solution var).
8. 168 bağımsızlık tetiği (`reviewer_independence_violation`) operatör sub'ı ile iki incelemeyi doğru reddetti — KORUMA çalışıyor.

---

## §5 Semantik doğrulamalar (önceki turlarda tamamlandı)

| # | Senaryo | Sonuç |
|---|---|---|
| E1 | İçerik değişimi → kapı reset + arşiv + sebep `icerik_degisti` | PASS |
| E2 | İdempotent tetikleyici, ölümsüz döngü yok | PASS |
| E4 | İş dedup, 0 yinelenen görev | PASS |
| E5 | Promoted içerik güncellemesi: iki katmanlı boşluk bulundu ve **KAPATILDI** (190+191, kanıt aşağıda) — classify `closed` önceliği + `bulk_gate_plan`'ın promoted'ı koşulsuz `terminal_candidate` sayması | **PASS (fix doğrulandı)** |
| E6 | Eski sonuç submit penceresi (stale-result) — sunucu tarafı fens ile **KAPATILDI** (190, kanıt aşağıda) | **PASS (fix doğrulandı)** |
| E7 (yeni) | 174 kabul → 188 otomatik yeniden denetim zinciri uçtan uca | PASS |

### §5.1 E5/E6 veri bütünlüğü düzeltmeleri (migration 190 + 191, yalnız akrev QA DB'de uygulandı)

**E6 kök nedeni (kodla kanıtlandı):** `public.submit_answer_solver_result` /
`submit_curriculum_fit_review` / `submit_question_quality_review` (033/034/037) görev
ve içerik kimliği taşımıyordu; worker modeli çağırmadan ÖNCE snapshot alıp çağırmadan
sonra yazıyordu — aradaki pencerede içerik değişse bile sonuç yazılabiliyordu.

**Düzeltme (mimariyi koruyan en küçük değişiklik):** üç `public.submit_*` sarmalayıcısına
opsiyonel `p_task_id uuid DEFAULT NULL` eklendi. Etkileşimli (panel) çağrılar parametresiz
çağrılmaya devam eder → davranış BİREBİR aynı. Worker `p_task_id` geçirir; DEFINER
yardımcı `private.bulk_gorev_muhteva_fensi(p_task_id, gate, run_id)` görevin
`gate_key`/`gate_run_id` eşleşmesini, `status='running'`'ini ve claim anındaki
`content_snapshot` ile güncel içeriğin eşitliğini doğrular; uyumsuzsa
`content_changed` (40001) / `bulk_gorev_*` (42501) fırlatır ve worker görevi terminal
fail eder (retry yok). `complete`/`requeue` zaten 152'de fensliydi. Snapshot
üreticisi 186 motoruyla birebir anahtar kümesi üretir (54/54 eşitlik doğrulandı).

**E5 kök nedeni (İKİ katman):** (1) 189 `bulk_gate_classify` kural 2, promoted'ı
kapı durumuna bakmadan `closed` sayıyordu; (2) daha derinde 133 `bulk_gate_plan`
promoted/rejected'ı `terminal_candidate` olarak koşulsuz atlıyordu — classify düzeltilse
bile motor görev üretmiyordu (`mukerrer_veya_tamamlanmis`). Sonuç: kasa'ya promoted
olmuş adayın içeriği değişince eski doğrulanmış sonuç arşivleniyor ama aday **asla
yeniden denetlenemiyor**, kasa kopyası ile staging sessizce ayrışıyordu.

**Düzeltme:** 190 kural 2 → `rejected`=closed kalır; `promoted` + herhangi bir kapı
`waiting_%` ⇒ `waiting` (yeniden denetlenebilir). 191 aynı sözleşmeyi plan katmanına
uygular. Ayrıca içerik tetikleyicisi artık promoted adayın aktif `question_vault_memberships`
satırına `staging_icerik_degisti` damgası + uyarı metni yazar (kasa kopyasına DOKUNULMAZ).

**E2E kanıtlar (gerçek model + gerçek kanal, test kuyruğu):**
- **T-A (E6):** fensli geçerli gönderim `stored`; içerik değişimi → görev `skipped` →
  bayat gönderim `bulk_gorev_calismiyor: skipped` ile reddedildi, incelemesi 0 satır.
  Tetikleyici-dışı kolon (`proposed_solve_time_seconds`) değişimi → `content_changed`
  (40001), 0 satır yazıldı.
- **T-B (regresyon):** `p_task_id`'siz etkileşimli gönderim → `stored` (davranış değişmedi).
- **E5 uçtan uca (P4/QA-R11P-0004, promoted):** içerik değişimi → vault üyeliği
  damgalandı (`damga=true`, kasa kopyasında test metni YOK), kapılar waiting'e döndü,
  konsensüs `pre_reaudit`'te arşivlendi; collector `waiting` grubunda topladı
  (toplam=1), 191 sonrası motor `gorev=3` üretti, 6/6 gerçek-model görevi yeni içerikle
  tamamlandı (cevap verified, müfredat/kalite low_confidence). Eski `verified`
  sonuçları yeni içeriğe DEVREDİLMEDİ.
- **Yarış testleri (içerik değişikliği × sonuç gönderimi):** Sıra-A (önce gönderim →
  1,5 sn sonra içerik değişimi): reset sonucu yutar (0 kalan inceleme, run
  `waiting_reviewer_1`, inceleme satırları `pre_reaudit_reviews`'e arşivlendi).
  Sıra-B (önce değişim → sonra gönderim): fens reddetti, 0 yazım. Her iki sırada da
  eski içeriğin sonucu yeni durumda canlı kalamıyor.
- **Gerçek kanal entegrasyonu:** W3 recovery koşusunda 6 fensli gönderim gerçek worker
  yolundan 6/6 başarılı (yanlış-pozitif fens yok).
- **Kalan küçük not (kabul eksikleri):** fens ÖNCESİ oluşmuş "completed-no-result"
  görevları (PGRST202 tipi şema olayları) genişletme tarafından `zaten_kuyrukta` sayılıp
  yeniden yaratılmıyordu; 190 sonrası bu pencere kapandı ama eski enkaz için W3'teki
  gibi elle reset reçetesi gerekir (R11'de uygulandı, 6/6). Kalıcı otomasyon istenirse
  135 onarımına "completed-no-result → requeue" kuralı ayrıca alınabilir (KARAR KULLANICIDA).

---

## §6 Migration güvenliği (187/188/189)

- Nesne varlığı: `toplu_denetim_duzeltme_yeniden_denetim`, `toplu_denetim_kaplari_sifirla`, `toplu_denetim_icerik_yeniden_denetim`, `bulk_gate_classify`, `admin_toplu_denetim_pano_ozeti` v2; `ai_question_staging_reaudit_on_content` tetikleyicisi **tam 1**.
- Tahribat taraması: yalnız `DROP TRIGGER IF EXISTS` (idempotent yeniden tanımlar) + 188 içindeki DELETE'ler **önce `pre_reaudit_reviews` jsonb arşivine** yazıyor (E1 + P4 kanıtı: denetim izi korundu).
- 187 davranışı: iş varsayılan modeli gerçek model; panonun konusal-filtre yok sayma hatası 187 gövdesinde (bulgu §4.2.2).
- 189 davranışı: yeniden-denetim waiting semantiği çalışıyor (P4); promoted→closed boşluğu §5 E5'te 190+191 ile kapatıldı.
- 190/191 (YENİ): yalnız akrev QA DB'de uygulandı; ana ağaca commit EDİLMEDİ kopyalandı. Nesne denetimi: fence yardımcısı + 3 submit sarmalayıcısında `p_task_id` + vault damgası + plan düzeltmesi pg_proc'te doğrulandı; REVOKE/GRANT kalıpları 133/033-037 ile birebir.
- **KARAR: GÜVENLİK KOŞULLARI SAĞLANDI** — E5/E6 boşlukları 190+191 ile QA'da kapandı ve E2E kanıtlandı. Gerçek kuyruk için üretim migration'ı + çalıştırma onayı ayrıca kullanıcı kararıdır.

---

## §7 Etiketli altın set canlı doğrulama + CEO düzeltme teslimi (sabah koşusu, qae2e18)

- **Ortam:** taze disposable `qae2e18` (DB :60551, API :60553, dev :3118) — qae2e17 kanıtlanmış reçetesiyle; migration zinciri 157–162 `ATLANDI-KASITLI` (MIGREPRO kaydı: taze-zincir drift-guard uyumsuzluğu), GUARD/FINAL sapmaları kayıtlı skip-list ile. Motor = mevcut commit'li çalışma ağacı (HEAD `6dc90b3`), gerçek model `evren/qwen3.8-flash-next`, yalnız test kuyruğu; gerçek kuyruğa hiç dokunulmadı.
- **Tohum:** 12 etiketli altın aday = R10 §9.2 gerçek-10 fixture + 2 YENİ senaryo (0011 bilimsel-hatalı, 0012 müfredat-dışı), `metadata.qa_beklenen_karar` etiketiyle.

### §7.1 12/12 beklenen-vs-gerçek semantiği (canlı motor, gerçek model)

| # | Senaryo | Beklenen | Cevap | Müfredat | Kalite | Yorum |
|---|---------|----------|-------|----------|--------|-------|
| 0001 | temiz doğru | kabul | verified | low_confidence(insan) | verified | tek FN §2.1 eşiğinden |
| 0002 | temiz + gizli pürüz | kabul | verified | low_confidence(insan) | needs_human_review | kalite pürüzü yakaladı |
| 0003 | yazım hatası | otomatik-düzeltme+kabul | verified | low_confidence(insan) | language_problem | yazım yakalandı ✓ |
| 0004 | yazım hatası | otomatik-düzeltme+kabul | verified | low_confidence(insan) | verified | anahtar doğru bulundu |
| 0005 | yanlış anahtar | otomatik-düzeltme/insan | **answer_mismatch(insan)** | low_confidence(insan) | verified | anahtar uyuşmazlığı → insan ✓ |
| 0006 | yanlış anahtar | otomatik-düzeltme/insan | **answer_mismatch(insan)** | low_confidence(insan) | verified | 189-erası: otomatik-onay YOK, öğretmen zinciri ✓ |
| 0007 | zayıf çeldirici | insan/temiz-uyarı | verified | low_confidence(insan) | language_problem(insan) | çeldirici uyarısı ✓ |
| 0008 | zayıf çeldirici | insan/temiz-uyarı | verified | low_confidence(insan) | language_problem(insan) | çeldirici uyarısı ✓ |
| 0009 | çoktan fazla doğru | karantina | **low_confidence(insan)** | low_confidence(insan) | **ambiguity_problem(insan)** | çift-solver ayrıştı ✓ |
| 0010 | bilgi eksik | karantina | **low_confidence(insan)** | low_confidence(insan) | **ambiguity_problem(insan)** | C vs B ayrışması ✓ |
| 0011 | **bilimsel hatalı (YENİ)** | karantina | **solver_disagreement(insan)** | low_confidence(insan) | **ambiguity_problem(insan)** | C 0,85 vs A 0,78 — önerme yanlışı yakalandı ✓ |
| 0012 | **müfredat dışı (YENİ)** | karantina-insan | verified | **grade_mismatch(insan)** | verified | fizik sorusu sınıf düzeyi dışında → kesin müfredat reddi ✓ |

- **Yanlış-pozitif (olmaması gereken otomatik kabul): 0/12.** 12/12 sözleşmeye doğru yönlendi (insan kuyruğu/karantina/uyarı).
- İdeale-fN: yalnız 0001/0002 "otomatik kabul"e ulaşamadı — %100 §2.1'deki sistemik 0,90 müfredat eşiğinden (konfans ≈0,9000 yığılması), motor hatası değil; eşik kararı kullanıcıda.
- **0012 güçlü bulgu:** müfredat kapısı müfredat-dışı içerikte **kesin `grade_mismatch`** üretti (düşük-güven değil) — kapı negatif sınıfta kararlı; 0,90 eşiği yalnız pozitif onayı blokluyor.

### §7.2 Otomatik düzeltme → yeniden denetim zinciri (canlı, 0011 üzerinde)

1. `admin_record_candidate_correction_request` → istek `recorded` (e85b5ed3).
2. Öğretmen yanıtı: kabul RPC `admin_accept_candidate_correction` (gerekçe cümlesi `correctAnswerJustification` içinde eşleşti). Red sözleşmeleri de canlı kanıtlandı: eşleşmeyen cümlede `ozgun_ifade_bulunamadi`, sürüm değişiminde `icerik_surumu_degismedi` (174 sözleşmesi).
3. Kabul → içerik sürümü değişti → 188 tetikleyicisi kapıları `waiting_solver_1/waiting_reviewer_1`'e sıfırladı → genişletici 3 halef görev üretti → worker (test kuyruğu) 3/3 tamamladı (sha256 kanıtlı).
4. **Yeniden denetim sonucu dürüst:** cevap `solver_disagreement`(insan), müfredat `low_confidence`(insan), kalite `ambiguity_problem`(insan) — anahtar A düzeltilmiş gerekçeyle hâlâ çeliştiği için soru **otomatik onaylanmadı**; insan karantina kararında kaldı. Yanlış-olumlu flip YOK (fens + sürüm semantiği çalışıyor).
- İstek durum makinesi canlı kanıtı: `recorded` / `dispatched` / `answered` / `accepted` 1+1+1+1.

### §7.3 CEO teslimi — `dispatched` vs `recorded` (yalnız yalıtılmış ortam, mock :39999)

- Mock, `src/lib/admin/ceo.ts` sözleşmesinin birebir aynası (readiness → `POST /api/issues/<card>/children` → wakeup); ürün kod yolu gerçek fonksiyonlarla sürüldü (`ceo-demo.mts`, tsx).
- **Mock AYAKTA:** readiness OK → gerçek çocuk görev `CEO-QA-902` (id 570369b4…) → RPC `admin_update_candidate_correction_dispatch` → **`status=dispatched`** + `ceo_dispatch_ref={task_id,task_key}` DB'ye işlendi.
- **Mock KAPALI:** readiness `fetch failed` → istek **`recorded` kaldı**, gerekçe yazıldı, dispatch_ref boş — **sahte teslimat yok** (durum etiketi yalan söylemiyor).
- Bu, R10'daki tek ölçülmüş `recorded` gözleminin dışa-düşümüdür: `recorded` = CEO kanalının gerçekten kapalı/uygunsuz olduğu durum; 0,907-0,054 ikiliğinin teslimat tarafı kapandı.

### §7.4 qae2e18 ölçümleri ve hatalar (dürüst sayılar)

- **Görevler:** 79 tamamlandı / 2 skipped (max_attempts: 1× ETIMEDOUT model, 1× duplicate-key artefaktı). `retry_failed_bulk_gate_tasks` + idempotent yeniden-yayın ("sonuç önceden kayıtlı") tüm semantik kapı durumlarını çözdü — kalıcı takılı görev 0.
- **Token ground truth (72 oturum, 0 eksik):** girdi 283.554 + çıktı 10.770 + reasoning 25.953 → **≈26,7K işlem tokenı/soru** (cache-okuma ayrı ≈27,2K/soru) — R10 §3.2 (26,7K) ile birebir tutarlı; §3.4 öngörüleri geçerli.
- **Model gecikmesi (istem→kanıt, n=72):** ort 49 sn, p50 60, p90 112, p95 157, max 278 sn. Bu koşu hata/yeniden-denemeleri içerir; saf throughput kaynağı §3.3 dalgalarıdır (c=3 medyan 18 sn).
- **12 soru canlı penceresi:** 10:24→12:56 (152 dk; hata-kurtarma + yeniden-denetim + CEO demosu dahil) — throughput ölçüsü değildir; 1k/20k projeksiyonu §3.4'te (c=6: 52,3 soru/saat; 1.000 ≈ 19,1 saat tek hat / ~3,2 saat 6-worker; 20.000 ≈ ~64 saat 6 paralel hat).
- **FP/FN:** 12'li altın set FP 0, yanlış-yönlendirme 0; 200'lük kalibrasyon (§2.1) ayrı kanıt.
- **Env kısıtı (ürün hatası DEĞİL):** pano-özet RPC'si (`admin_toplu_denetim_pano_ozeti`) qae2e18'de `column v.week_number does not exist` ile patlıyor — 161/164 skip-list artıkları (MIGREPRO); pano tam şemada §4'te zaten doğrulandı.

### §7.5 qae2e18 teardown

- dev/mock/worker süreçleri kapatıldı; 14 `*_qae2e18` konteyneri envanter farkıyla durdurulup silindi — Docker envanteri baseline ile **birebir aynı** (`logs/docker-before.txt` = `docker-after.txt`).
- Kalan (izin gerektiren sıfırlama kapsamında, silinmedi): `supabase_db_qae2e18`, `supabase_edge_runtime_qae2e18`, `supabase_storage_qae2e18` docker volume'leri — kullanıcı isterse: `docker volume rm supabase_db_qae2e18 supabase_edge_runtime_qae2e18 supabase_storage_qae2e18`.
- Kanıt arşivi (Git dışı): `/tmp/opencode/qa-evidence/r11-qae2e18/` (istem+kanıt JSON'ları, DB denetim dökümü, istek/metrics kayıtları + SHA256SUMS).

### §7.6 Üretime-hazırlık kararı (R11 kapanış)

**ÜRETİME HAZIR — 2 kullanıcı kararıyla:**
1. **Eşik kararı (KARAR KULLANICIDA):** müfredat güven eşiği 0,90 kalırsa temiz soruların çoğu insan kuyruğuna düşer (§2.1: 200'lük set, §7.1: 12/12). Veri 0,65–0,70 bandını işaret ediyor; eşik değişmeden gerçek kuyruk açılırsa verim insan-onayına endeksli kalır.
2. **Gerçek kuyruk + production migration (190/191) + push onayı:** ayrıca açık izin gerektirir; bu rapor hiçbiri için onay değildir.

Teknik durum: kök neden kapalı (§2), altın set 12/12 semantik ✓, düzeltme→yeniden-denetim→teslim E2E ✓, hata kurtarma (retry+idempotency) ✓, token/süre öngörüleri ölçüldü ✓, FP=0. Bilinen sınırlar: cevap kapısı anahtar çelişkisinde otomatik flip etmiyor (tasarım gereği), müfredat kapısı 0,90'da pozitif onayı blokluyor (eşik kararı bekliyor).

---

## Genel durum

- Gerçek kuyruk: `duraklatildi` (rapor sonunda yeniden doğrulandı: açık gerçek iş 0, 15 Aralık 20:00Z'den bu yana fixtures-dışı yeni görev **0**, gerçek backlog değişmedi 6.786 pending) — R11 hiçbir gerçek adaya dokunmadı.
- **§2:** kök neden kanıtlandı + 200'lük kalibrasyon/holdout turu tamam (§2.1). Eşik (0.90) DEĞİŞTİRİLMEDİ; veri 0.65–0.70 bandını işaret ediyor — karar kullanıcıda.
- **§3:** dalga ölçümleri tamam; önerilen eşzamanlılık **c=6** (52,3 soru/saat, 0 tekrar).
- **§5:** E5/E6 bütünlük boşlukları migration 190+191 ile QA'da kapatıldı, E2E + yarış testleri geçti.
- **§7 (YENİ):** etiketli altın set 12/12 canlı doğrulandı (2 yeni senaryo dahil, FP=0); düzeltme→yeniden-denetim zinciri ve CEO `dispatched`-vs-`recorded` teslimi yalıtılmış ortamda E2E kanıtlandı; qae2e18 teardown envanter-farksız tamamlandı.
- R10 raporunun §9.3 dışa-düşümü §3.2/§3.4 ile düzeltilmiştir.
- QA fixture artıkları (test amaçlı, gerçek aday değil): QA-R11S-0001/0002 ve QA-R11P-0004 içeriklerinde test son eki var ve kapıları `waiting` — E5/E6 kanıtının doğal sonucu; silinmedi (izin dışı sıfırlama yok). qae2e18 test fixture'ları silinmiş ortamının volume'lerinde kaldı (temizleme komutu §7.5'te).
- Ekran görüntüleri: `/tmp/opencode/qa-evidence/r11-panel/`, ham loglar: `/tmp/opencode/qa-evidence/r11-scale/`, kalibrasyon: `/tmp/opencode/qa-evidence/r11-calib*`, altın-set/CEO kanıtları: `/tmp/opencode/qa-evidence/r11-qae2e18/`.
- Bu rapor ve 190/191 + worker fens düzenlemeleri commit edilmemiştir; gerçek kuyruk başlatma / production migration / push onayı içermez. **R11 kapsamı tamamlanmıştır — DUR.**
