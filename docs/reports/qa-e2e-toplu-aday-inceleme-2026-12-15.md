# QA E2E Kabul Testi — Toplu Aday İnceleme Pipeline (disposable izole ortam)

- **Görev:** Toplu soru inceleme özelliklerinin (denetime gönderme, toplu nihai onay + kasaya aktarma, toplu düzeltmeye gönderme) gerçek tarayıcı üzerinden Kabul Testi — kullanıcı onayı 2026-12-15
- **Tarih:** 15 Aralık 2026
- **Sonuç:** **4 kategori PASS, 1 kategori PASS (bilinen boşlukla birlikte)** — nihai kabul kararı kullanıcıya aittir
- **Kapsam dışı:** commit/push yok, production/dev DB'ye dokunulmadı, yeni migration yok

## 1. Ortam ve Yöntem

| Öğe | Değer |
|---|---|
| Disposable Supabase stack | proje `qabulk15`, portlar 60421–60424 (ana stack 54322/55321 ve akrev 60321–60324 ile sıfır çakışma) |
| Uygulama | repo kopyası `/tmp/opencode/qa-bulk-e2e-20261215/app`, `next dev` 127.0.0.1:3111, `.env.local` yalnız disposable anahtarlarla |
| Migration zinciri | 175 dosya, `clean_install` kalıbı + hook'lar; C2 şema kontrolü yeşil |
| CEO yalıtımı | `CEO_API_BASE_URL=http://127.0.0.1:39999` (ölü uç) — production Paperclip (3100) asla görülmedi; düzeltme gönderimi `recorded` + dürüst gerekçe |
| Tarayıcı | Gerçek Chromium (Playwright 1.x, headless), 1440×900, Admin Panel menüleri üzerinden; her adıfta tam sayfa ekran görüntüsü |
| DB kanıtı | Her yazma adımı öncesi/sonrası ham `psql` anlık görüntüleri (`evidence/db/00-baseline … 05-final`) |
| Kişilikler | `qa-bulk-admin` (super_admin bağlı), `qa-bulk-yetkisiz` (rolsüz); parolalar yalnız 0600 dosyada, bu raporda yok |
| Fixture | Marker `QA-BULK-E2E-20261215`: Paket A (A1/A2 geçen + A3 answer_mismatch, iki farklı haftalık kasaya hedefli), Paket B (B1 talep bağlantısız, B2 kapsam uyumsuz, B3 alt konu belirsiz) |

Kanıt dizini: `/tmp/opencode/qa-bulk-e2e-20261215/evidence/` (35 ekran görüntüsü, 8 faz logu `logs/run-S*.jsonl`, 6 ham DB anlık görüntüsü `db/*.txt`).

## 2. Kategori Sonuçları

### Kategori 1 — Menü / Filtreleme / Seçim → **PASS**
- **Beklenen:** Ders+Sınıf filtresi yalnız ilgili adayları listeler; "Filtrelenenlerin tümünü seç" filtreye uyan herkesi seçer; seçim panel-bazlı ve saydamdır.
- **Gerçekleşen:** Matematik+9 filtresi 3/3 satır; "Filtrelenenlerin tümünü seç (3)" → "Aday seçimi (3 seçili)"; Kasa ve Düzeltme panellerinin seçimleri bağımsız (her biri kendi "0 seçili" lejandını korudu). Paket B'de (3), Düzeltme panelinde "Denetimde geçmeyenler" filtresi yalnız A3'ü (1) listeledi — sınıf filtresi 9'dan başkasını seçenek sunmadı (fixture'da 9 dışı aday yok, dürüst liste).
- **Kanıt:** `shots/S1-01…03`, `S6-28`; log `run-S1.jsonl`, `run-S6.jsonl`.

### Kategori 2 — Denetim ve Onay → **PASS**
- **Beklenen:** Kapsam önizlemesi YAZMAZ; başlatma denetim görevlerini kuyruğa alır; ikinci denetimde geçmiş sonuçlu kapılar yeniden görev açmaz; hazırlık değerlendirmesi sözleşmeye uygun adayları onaya açar; toplu onay yalnız uygun adayları onaylar ve soru bankasına taşır (öğrenciye yayınlamaz).
- **Gerçekleşen:**
  - Önizleme → "Onayla ve başlat": 3 aday kapsandı; tüm otomatik kapılarda mevcut sonuç olduğundan plan 0 görev üretti (3 tıklama denemesi = 3 şeffaf koşu kaydı, `planned_task_count=0`, görev tablosu boş — mükerrer görev yok).
  - Readiness: A1/A2 "Onaya hazır %100", A3 "İnsan denetimi bekliyor %80 — bekleyen: answer_verification_not_passed" (gerçek 038 kapı motoru, deterministik).
  - Toplu onay: yalnız 2 uygun aday listelendi; onay sonucu "2 onaylandı, 0 başarısız"; onay sonrası `questions` A1/A2 `approved`, staging `promoted`, **`is_active` aktivasyonu aktarımda** (040 zinciri) — onay anında öğrenci yayını yok. İkinci onay girişiminde A1/A2 artık listede yok (UI seviyesinde engelli).
  - Yenileme sonrası sayılar ve liste durumu aynı kaldı.
- **Kanıt:** `shots/S2-05…09`, `S3-10…15`; `db/01-after-s2.txt`, `db/02-after-s3.txt`.
- **Dürüst not:** Disposable ortamda ai-worker olmadığı için bu oturumda 0'dan görev üretilip worker tarafından işlenen uçtan uca kuyruk işleme adımı test EDİLMEDİ (PASS sayılmadı); kuyruk yapısı ve atlanma mantığı doğrulandı. Worker tarafı Faz QA tesliminde (2026-12-11) ayrıca ele alınmıştı.

### Kategori 3 — Kasa Hedefleme ve Aktarım → **PASS**
- **Beklenen:** Önizleme-yazma ayrımı; hedef kasa sunucuda aday başına yeniden çözülür; onaysız/bağlantısız/kapsamsız aday gerekçeli bekler; tek işlemde farklı hedef kasalara yerleşir; tekrar çalıştırma sayıları değiştirmez; bayat önizleme üzerine yazma sunucu tarafında engellenir.
- **Gerçekleşen:**
  - Onaysız önizleme: 0 aktarılabilir / 3 bekleyen, her biri kendi hedef kasası + gerekçesiyle (13/14/13); yazma düğmesi devre dışı.
  - Onaylı önizleme: **2 aktarılabilir (A1→9.Matematik.kolay.13, A2→9.Matematik.kolay.14 — iki FARKLI haftalık kasa) + 1 bekleyen (A3 "Nihai onay yapılmadan kasaya aktarılamaz")**; tek tıklamada yazma: "2 başarılı, 0 başarısız", preview↔yazma↔DB birebir aynı.
  - İlk yazma sonrası UI yazma düğmesini kaldırır; yenileme + yeniden önizleme: "Zaten yerleşik 2", aktarılabilir 0, düğme devre dışı → **ikinci yazış sayıları değiştirmedi** (DB'de üyelik/yerleşim artışı 0).
  - **Bayat yazma (stale) kanıtı:** A1 önizlemede "aktarılabilir" iken dışarıdan eşzamanlı yerleşim yapıldı (`place_question_in_weekly_vault`, service rolü, 14'e) → bayat önizleme üzerinde yazma tıklaması **sunucu yeniden doğrulamasıyla engellendi**: "Transfer engelli: başka kasada aktif üyelik var (151 tek kasa kuralı)", yerleşim artışı 0. Kasa hedefi hiçbir zaman önizlemeden/istemciden güvenilir girdi olarak alınmadı.
  - Giriş doğrulaması yan bulgusu: geçersiz `p_source` ("qa_dis_simulasyon") PostgREST seviyesinde 400 ile reddedildi (enum kapısı çalışıyor).
- **Kanıt:** `shots/S2-04`, `S4-16…20`, `S4b-34…36`; `db/02-after-s3.txt`, `db/03-after-s5.txt`; log `run-S4.jsonl`, `run-S4b.jsonl`.

### Kategori 4 — Düzeltme Kuyruğu ve Yeniden Denetim → **PASS (bilinen boşlukla)**
- **Beklenen:** Geçmeyen aday mevcut düzeltme kuyruğuna gönderilir; ikinci gönderim yeni görev AÇMAZ; öğretmen yanıtı sonrası operatör kabulü çözüm gerekçesini günceller ve yeni içerik sürümü üretir; aday yeniden denetime dönebilmelidir.
- **Gerçekleşen:**
  - Gönderim: "Kayıtlı — yönlendirme bekliyor" (CEO ucu bilinçli ölü → sahte görev kimliği yok, dürüst durum). DB: tek `candidate_correction_requests` satırı.
  - İkinci gönderim: **"Mevcut görevden devam edildi — ikinci görev açılmadı"** (DB hâlâ 1 satır).
  - Öğretmen yanıtı harici RPC ile simüle edildi (`admin_record_correction_teacher_response`, task "QA-SIM-OGRETMEN-1"); aday detay panelinde "Düzeltmeyi kabul et ve uygula" tarayıcıda tıklandı → **"Düzeltme kabul edildi ve çözüm gerekçesine uygulandı · Yeni içerik sürümü: 2d5a418c…"**, istek `accepted`.
  - **Yeniden denetim boşluğu (yeniden üretildi):** Kabul sonrası "Toplu kapı kontrolü" önizlemesi A3 için hiçbir kapıda yeni görev planlamadı ("Yeniden çalıştırılmayanlar: Cevap doğrulama · kapı 'mismatch' döndürdü"). Neden: `admin_accept_candidate_correction` (174) eski `ai_answer_verification_runs` kayıtlarını geçersiz KILMAZ; 133 plan mantığı yalnız mevcut run durumuna bakar → düzeltilmiş soru fiilen yeniden denetlenemez. Bu, 2026-12-11 teslim raporunda (§ "yeniden denetim akışında açık eksik") belgelenmiş, toplu özellikten BAĞIMSIZ mevcut bir eksiktir.
  - **Önerilen düzeltme:** Kabul RPC'sinde içerik sürümüne duyarlı geçersizleştirme: accept sırasında eski answer/quality run'ları `superseded` işaretlenmeli VEYA 133 plan atlaması `run.content_version = staging.content_version` eşleştiğinde yalnızca atlayacak şekilde güçlendirilmeli (birleştirilmemiş worktree dalında 186 numaralı migration bu yöndedir).
- **Kanıt:** `shots/S5-22…27`; `db/03-after-s5.txt` (1 istek, `accepted`, içerik sürümü 6f181d27…); log `run-S5.jsonl`.

### Kategori 5 — İdempotentlik / Yetki / Veri Bütünlüğü → **PASS**
- **Beklenen:** Her yazma işleminde ikinci tık / hızlı çift tık / yenileme sonrası sayaçlar ve DB satırları sabit; mükerrer denetim görevi, kasa üyeliği, açık düzeltme isteği yok; belirsiz/onaysız/bağlantısız/kapsamsız ve yetkisiz senaryolar fail-closed.
- **Gerçekleşen:**
  - Başlatma 3 girişimi (tık, ikinci tık, dblclick) → 3 şeffaf koşu kaydı, **0 görev, mükerrer (aday+kapı+rol) görev 0**.
  - Onay yazma sonrası ikinci girişim UI'da engelli + DB'de soru başına tek satır.
  - Aktarım: yazma tekrarı "zaten yerleşik", mükerrer membership/placement 0 (ham sorgu: `group by … having count(*)>1` → 0 satır).
  - Düzeltme: çift gönderim → tek istek; `recorded/answered` mükerrer açık istek 0.
  - Paket B fail-closed: B1 "üretim talebiyle bağlantılı değil", B2 "Sınıf uyuşmuyor: aday 9. sınıf, kasa 10. sınıf", B3 önce "Nihai onay bekliyor" → onay sonrası "Seçim bekliyor (alt konu çözülemedi)" — hepsi 0 aktarılabilir, düğme devre dışı, B paketi için tek bir kasa yazması oluşmadı. B3 onaylandı ama `is_active=f` kaldı (öğrenciye sızmaz ✓).
  - Yetkisiz: rolsüz kullanıcı girişi `/dashboard`'a yönlenir; `/admin/candidate-batches/A/adaylar` VE paket detayı URL'lerine doğrudan erişim **/dashboard'a yönlendirilir** (erişim yok).
  - Final bütünlük sorgusu (mükerrer üyelik/yerleşim/açık istek): **0 satır**.
- **Kanıt:** `shots/S6-28…30`, `S7-31…33`; `db/04-after-s6.txt`, `db/05-final.txt`; log `run-S6.jsonl`, `run-S7.jsonl`.

## 3. Aday Bazlı Nihai Durum (ham DB, 05-final)

| Aday | Hikâye | staging | soru | kasa yerleşimi | düzeltme |
|---|---|---|---|---|---|
| A1 | geçen → onay → aktarım; ardından S4b senaryosu için yerleşimi silinip dışarıdan 14'e alındı | promoted | approved, active | 9.Matematik.kolay.14 (tek) | — |
| A2 | geçen → onay → aktarım (tek gerçek toplu yazma) | promoted | approved, active | 9.Matematik.kolay.14 (tek) | — |
| A3 | answer_mismatch → toplu düzeltme → öğretmen → kabul (yeni içerik sürümü) | needs_review | yok | — | 1 istek, `accepted` |
| B1 | talep bağlantısı yok | needs_review | yok | — (0 yazma) | — |
| B2 | kapsam uyumsuz (9→10 kasa) | needs_review | yok | — (0 yazma) | — |
| B3 | alt konu belirsiz → onaylandı ama seçim bekliyor | promoted | approved, **is_active=f** | — (0 yazma) | — |

Sayılar: denetime gönderilen koşu 4 (0 yeni görev — tüm kapılarda mevcut sonuç), kasaya yerleşen 2, düzeltmeye giden 1 (kabul edildi), seçim bekleyen 1, engelli 2, mükerrer kayıt 0.

## 4. Bulgular ve Notlar

1. **Bilinen boşluk (BUG, mevcut, toplu özelliğe özgü değil):** 174 kabul RPC'si eski kapı koşularını geçersizleştirmediği için düzeltilen aday fiilen yeniden denetlenemiyor (Kategori 4). Sebep + önerilen düzeltme yukarıda; 186 migration'lı birleştirilmemiş dal mevcut.
2. **Not (doğru davranış):** İlk yazma sonrası Kasa paneli yazma düğmesini kaldırır → "aynı düğmeye ikinci tık" yapısal olarak imkânsız; gerçek ikinci girişim yenileme+yeniden önizleme yolunda "zaten yerleşik + devre dışı" ile kanıtlandı.
3. **Not (dürüst durum):** CEO ucu bilinçli ölü olduğu için düzeltme gönderimi `ceo_card_task_id` olmadan `recorded` kaldı; production'da gerçek görev kimliği Paperclip tarafından doldurulur — panel "yönlendirme bekliyor" gerekçesini dürüstçe gösterdi.
4. **Küçük gözlem:** `/login` ve panel açılışında React hydration uyarısı (konsol hatası) — mevcut kod tabanından gelen kozmetik sorun, bu özelliklerle ilgisiz, tek satır bulgu olarak not edildi.
5. **Test ortamı müdahalesi (rapora şeffaflık):** S4b bayat-yazma senaryosu için A1'in S4'te oluşan 13 kasası yerleşimi disposable DB'den silindi ve dış RPC ile 14'e taşındı; bu yüzden nihai tabloda A1 14'te görünür. Bu, fixture müdahalesidir, uygulama hatası değildir.
6. **Test edilemedi (PASS sayılmadı):** ai-worker olmadığından sıfırdan üretilen görevlerin worker tarafından işlenmesi; worker tarafı Faz QA tesliminde ayrıca belgelendi.

## 5. Temizlik ve Envanter Doğrulaması

- `supabase stop --project-id qabulk15 --no-backup` → "Stopped supabase local development setup." (`evidence/09-supabase-stop.log`)
- Dev sunucu (yalnız cwd'si disposable kopya olan 3111 süreci) durduruldu (exit 143).
- Docker envanter farkı (`08-docker-before-stop.txt` → `10-docker-after-stop.txt`): **yalnızca 12 `*_qabulk15` konteyneri silindi**; ana stack `yarisma-programi` (6) ve `akrev` (8) konteynerleri aynen yerinde; kalan qabulk15 izi 0.
- Production (`supabase_db_akrev`) ve mevcut dev DB'sine hiçbir aşamada yazma yapılmadı; tüm yazmalar `qabulk15` içine oldu.
- Kanıtlar `/tmp/opencode/qa-bulk-e2e-20261215/evidence/` altında korundu; fixture ve kişilikler disposable stack ile birlikte silindi.

## 6. Nihai Değerlendirme

Toplu özelliklerin (denetime gönderme, toplu onay+kasa aktarımı, toplu düzeltme) kendi kapsamındaki tüm kabul kriterleri gerçek tarayıcı + ham DB kanıtıyla **PASS**. Tek FAIL eden davranış (yeniden denetimin görev planlamaması), toplu özellikten bağımsız, önceden belgelenmiş 174 kabul boşluğudur ve düzeltme yönü bellidir. **Kabul/ret kararı kullanıcıya aittir.** Kod tabanındaki toplu özellik değişiklikleri hâlâ commit edilmemiştir (kural gereği push/commit yapılmadı).
