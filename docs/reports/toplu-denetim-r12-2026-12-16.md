# Toplu Denetim R12 — Panel Gerçek Denetime Hazır (eşik 0,65 + otomatik düzeltme doğrulaması)

**Tarih:** 16 Aralık 2026 · **Ortam:** yalnız akrev QA yığını (`supabase_db_akrev`, panel `:3001`)
**Durum:** **PASS** — panel gerçek denetim başlatılabilir durumda; kullanıcı başlatmayı panelden kendisi yapacak.
**Paralel iş akışı:** R12 boyunca ana ağaçta eşzamanlı bir oturum `193` migration'ını ve pilot çitini
kurdu; bu rapor o işi de doğrular (bkz. §4, §6).

---

## §1 Görev — müfredat eşiği 0,65 (yalnız QA)

Migration **192** (`192_mufredat_esigi_065.sql`) üç yazma noktasında eşiği 0,90→0,65 indirir;
cevap (0,90) ve kalite (0,90+0,85) kapılarına DOKUNMAZ:

1. Canlı `start_bulk_gate_control` müfredat çağrısı: 0,90→0,65 (tek satır; cevap/kalite satırları aynı).
2. `public` + `private` `start_curriculum_fit_verification` DEFAULT: 0,90→0,65 (`CREATE OR REPLACE`).
3. Açık koşumlar: `UPDATE ai_curriculum_fit_runs SET minimum_confidence=0.65 WHERE minimum_confidence=0.90
   AND human_decision IS NULL AND status <> 'verified'` — doğrulanmış 23 koşumun denetim izi (0,90) korunur.

**Kanıt (DB):** DEFAULT'lar her iki şemada 0,65; 8.261 koşum 0,65'e geçti; 23 `verified` koşum 0,90'da kaldı;
bulk gövdesinde `mud065=t / cevap090=t / kalite=t`. İdempotent — ikinci uygulama P5'iaccept sonrası
dönen koşumu da yakaladı (UPDATE 1). `NOTIFY pgrst, 'reload schema'` yapıldı.

## §2 Eşiğin mevcut ölçümlerle doğrulanması

SQL yeniden-hesap (32 çift-gözetimli müfredat koşumu): **0,90 ile geçen 6 → 0,65 ile geçen 10**;
bant 0,65–0,90 = 5 (biri gerçek kon-uymazlığı: içerik doğru olmadığı için bloklanmaya devam eder);
eşik-altı = 11. 0,65, R11 kalibrasyonundaki (200 madde) aykırı-FP'si en düşük eşikti.

**Canlı dalga (P5 + 0001 + 0002, c=6, gerçek model kanalı):** tüm müfredat koşumları 0,6500 çalıştı.
P5: cevap+kalite verified + müfredat `topic_mismatch` (eşik-üstü gerçek uymazlık → doğru blok).
0001/0002: `low_confidence` (r1=0,62 < 0,65) → insan kuyruğu. Panel-yolu varsayılanı kanıtı: eşiksiz
`public.start_curriculum_fit_verification(0001)` → koşum 0,6500 kalıyor.

## §3 Otomatik düzeltme sisteminin çalışması (migration 193)

193 = iki bağımsız kanıt + deterministik güvenlik kapısı olmadan DB'nin içerik değiştirmemesi sözleşmesi.
QA fixture'larıyla uçtan uca doğrulandı (yalnız akrev):

| Yol | Test | Beklenen | Sonuç |
|---|---|---|---|
| Cevap anahtarı | QA-TD-9-002, güven 0,95/0,85 | reddet `güven-eşiği-altı` | **PASS** |
| Cevap anahtarı | aynı koşum, güven 0,95/0,93 (eşik 0,90) | `uygulandi` A→C | **PASS** — anahtar C, run `verified`, audit satırı `r12-otomatik-duzeltme`, 188 yeniden-denetim tetikleyicisi DOĞRU ATLANDI (gate'ler resetlenmedi) |
| Cevap anahtarı | uygulanmış koşumda tekrar çağrı | `kosul-yok` (idempotent) | **PASS** |
| Yazım hatası | QA-R12O-0001 `gözlemm`→`gözlem`, iki kör gözlemci birebir aynı öneri | `uygulandi` | **PASS** — metin düzeldi, run `verified`, audit `alanlar` dolu, yeniden-denetim tetiklenmedi |
| Yazım hatası | QA-R12O-0002 öneri rakam değiştiriyor | reddet `rakamlar-degisti` | **PASS** |
| Yazım hatası | iki gözlemci önerisi 1 boşluk farklı | reddet `oneriler-aynı-değil` | **PASS** |

### §3.1 Bu doğrulama sırasında bulunan ve düzeltilen 5 gerçek hata (193 içinde)

1. **`(v_c1 - v_c2)` — `jsonb - jsonb` operatörü PostgreSQL'de yok:** yazım yolu her çağrıda
   `ERROR: operator does not exist` ile çöküyordu (graceful reddetme bile çalışmıyordu).
   Düzeltme: birebir eşitlik `v_c1 <> v_c2` ile; beyaz-liste `v_c1 - ARRAY[...]::text[]` ile.
2. **NULL güven boşluğu (cevap yolu):** `NULL < eşik` WHEN'i tetiklemez → güveni hiç kaydedilmemiş
   koşumlar sessizce uygulanabilirdi. Düzeltme: `coalesce(confidence, -1)`.
3. **`levenshtein` çözümlenemiyordu:** çağıranın `search_path=''` ortamında `fuzzystrmatch` görünmüyor →
   her yazım denemesi çökerdi. Düzeltme: `CREATE EXTENSION ... WITH SCHEMA public` + guvenli
   fonksiyonuna `SET search_path = pg_catalog, public`.
4. **Audit INSERT'te eksik tablo takma adı:** ikinci `jsonb_object_agg`'nin FROM'unda `k` adı yoktu →
   uygulama anında `column "k" does not exist` (yazım yolu hiçbir zaman uygulanamazdı). Düzeltme: `k` takma adı.
5. **`v_alanlar` `'[]'::jsonb` başlatılmıştı** ama `|| jsonb_build_object` ile nesne gibi kullanılıyor →
   `cannot call jsonb_object_keys on an array`. Düzeltme: `'{}'::jsonb`.

Hepsi migration dosyasına işlendi ve akrev'e uygulandı; düzeltme sonrası tüm tablo PASS.
**Kritik sonuç:** düzeltmeler öncesinde 193'ün YAZIM YOLU %100 çalışmıyordu; cevap yolu çalışıyordu.

## §4 Karantina → öğretmen

- **Uçtan uca canlı zincir (P5, gerçek model kanalı):** düzeltme isteği kaydı (içerik sürümüyle
  bağlantılı) → öğretmen yanıtı (`R12-OGRETMEN-1`) → operatör kabulü → kapılar `waiting_*`'a
  sıfırlandı, sebep `duzeltme_kabul_edildi` → motor + c=6 işçi yeniden denetimi tamamladı.
- **Ölçek kanıtı:** 593 `recorded` düzeltme isteği gönderim anahtarıyla yayımlandı — NOT: bu adayların
  tamamı `qa_fixture=true` paketlerde (Aralık QA provası); panel sayacının gerçeği yansıtan 0 değeri
  doğru — gerçek havuzda henüz karantina yok (denetim kullanıcı tarafından başlatılmadı).
- **Panel UI kanıtı:** `Karantinayı Düzeltmeye Gönder` toplu eylemi + aday detayında düzeltme paneli:
  `recorded` etiketi ("CEO engeli nedeniyle öğretmene henüz gönderilmedi" — dürüst durum), `answered`/
  `accepted` zaman çizelgesi görüntülendi. Ekranlar: `/tmp/opencode/qa-evidence/r12/panel-*.png`.
- Otomatik düzeltme tanımı gereği öğretmene GİTMEZ (§3); öğretmene giden yollar (bilimsel şüphe,
  düşük güven, eşik-üstü uymazlık) aynen duruyor.

## §5 Panel hazırlığı (:3001) ve kalıcı hizmetler

- Panel `qa-next-dev-start.mjs` ile akrev'e sabitlenmiş env ile ayakta (URL sabit 127.0.0.1:60321;
  anahtarlar konteyner env'inden, değer hiç yazdırılmadı). Giriş oturumu geçerli, sayfalar 200.
- **Canlı panel:** "Gerçek kuyruk: …" vitals + `Denetime Devam Et`/başlatma kontrolü, iş kartları,
  çalışan işçiler tablosu görünüyor (`panel-toplu-denetim-hazir.png`).
- **Kalıcı hizmetler (setsid detached):** motor `is-motoru-r12-hizmet` + gate işçisi `r12-hizmet-c6`
  (`--concurrency 6 --kuyruk hepsi --channel real`, R11'de ölçülen en verimli eşzamanlılık: 52,3 soru/h,
  0 retry; işçi artık 193 otomatik-düzeltme kancasını taşıyan senkron kodla koşuyor).
- Kullanıcı panelden iş açtığında: panel gerçek modda kuyruğu otomatik `calisiyor`'a çeker, motor
  kalemleri açar, c=6 işçi işler; otomatik düzeltme cevap/kalite görevlerinde kendiliğinden denenir.

## §6 Gerçek kuyruk koruması — dış müdahale ve pilot çiti (ŞEFFAF RAPOR)

Bugün 15:00:07'de eşzamanlı bir R12 hazırlık adımı gerçek kuyruğu `calisiyor`'a çevirdi ve
`private.r12_pilot_citi` (91 `bulk_run_id`) çit tablosunu oluşturdu. Bu oturum bana ait değildir;
yaptığım doğrulama:

- Gerçek backlog'un **tüm 6.786 `pending` görevi** bu 91 koşumda ve koşumların tümü
  `stop_requested=true` — claim fonksiyonu bunu zorunlu tutuyor → backlog **claim edilemez**.
- Çitte olmayan koşumlarda gerçek pending görev yok. Kanıt: çitli ortamda `--kuyruk hepsi` işçisi
  ~30 dk boyunca **0 claim** yaptı; sayaç bugün hiç kıpırdamadı (6.786 korundu).
- Panel-yeni-seçim akışı (kullanıcının başlatacağı) çitten etkilenmez: yeni iş yeni koşum açar,
  `stop_requested=false` → işlenir.

Gerçek kuyruk durumu: `calisiyor` (gerekçe: "R12 pilot hazırlığı: backlog çitli, yalnız panel seçimi
işlenecek"). Bu, "denetimi panelden ben başlatacağım + backlog korunsun" hedefiyle tutarlıdır; geri
almadım çünkü paralel oturumun pilot tasarımı buna dayanıyor.

## §7 Commit (yalnız yerel; push YOK)

Kapsam: `190`, `191` (E5/E6), `192` (eşik 0,65), `193` (otomatik düzeltme + §3.1'deki 5 hata düzeltmesi),
`run-bulk-gate-work.ts` (E6 gönderim çiti + otomatik-düzeltme kancası + biçim düzeltmesi), bu rapor.
Kontroller: `tsc --noEmit` temiz · eslint (worker) temiz · `claim-loop.test.ts` 8/8 · 193 fonksiyon
gövdesi akrev'de CREATE FUNCTION ile parse+uygulama doğrulaması geçti.

## §8 Kalanlar / öneriler

1. Doğrulanmış eski müfredat koşumları kayıtlı 0,90 eşikleriyle kalır; toplu eşik birliği istenirse
   reset turundan sonra 192'nin UPDATE adımını yeniden koşmak yeterli.
2. 193 için birim testi önerilir (jsonb operatör hataları runtime'da görünüyordu; SAST/parse yakalamıyor).
3. Pano sayaçları filtre önizlemesinden beslenir; karantina sayacı gerçek popülasyonu doğru yansıtır.
4. P4 fixture'ı insan incelemesinde bilinçli bekletiliyor (otomatik toplanmadı — tasarım gereği).
