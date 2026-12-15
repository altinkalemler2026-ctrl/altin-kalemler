# QA-E2E16 — Entegre Teslim Doğrulama: Toplu İnceleme + İçerik-Sürümü Duyarlı Yeniden Denetim Zinciri

- **Tarih:** 15 Aralık 2026
- **Ortam:** Yalnız disposable `qae2e16` stack'i (portlar 60521–60524/60527/60529/60530, Next dev 127.0.0.1:3112, site_url :3112) — **rapor yazımından önce teardown edildi**
- **Önceki kabul:** `docs/reports/qa-e2e-toplu-aday-inceleme-2026-12-15.md` (qabulk15, 5 kategori PASS) — aynı ağaçta ve aynı zincirde geri dönüşsüz korunduğu bu koşuda yeniden doğrulandı
- **Nihai kabul kararı:** kullanıcıya aittir; bu rapor karar vermek için kanıt sunar

---

## 1. R10-vs-E2E tutarsızlığının kökü ve çözümü (delta)

| Bulgular | Kanıt |
|---|---|
| 184/186–189 yalnız `feat/konu-ihtiyac-ekrani` dalındaydı (`/tmp/opencode/konu-ihtiyac` @ `9ffb26d`, temiz worktree; dal 170–178'e sahip değil — lineage ayrık) | `git show 9ffb26d`, worktree durumu |
| R10 gerçek model koşusu **akrev stack'inde** (port 60321, test kuyruğu) yapıldı; 187 varsayılan model düzeltmesi orada üretildi | `toplu-denetim-teslim-2026-12-11.md §9` |
| Önceki disposable env (qabulk15) mevcut ağaçtan (≤178) kuruldu → zincir yoktu; **boşluk meşru biçimde yeniden üretildi**, ikinci bir çözüm ÜRETİLMEDİ | qabulk15 zincir logları |
| Çözüm: 5 migration dosyası `git show 9ffb26d:…` ile **birebir kopyalandı** (bağımlılık sırası: 184→186→187→188→189; 184/186 180–183'e bağımlı değil; 188 çekirdeği yalnız 033/034/037+133+staging'e dayanır) + worker'a tek `--kuyruk` bayrağı | bölüm 2 envanteri |

**Uyumluluk denemesi (174-accept + 186 planner + 187/188 trigger'ları birlikte):** 180 migration + 3 hook hatasız uygulandı; C2 doğrulaması `hist=180 isi186=1 isi_ac=1 trig187=1 trig188=1 sifirla188=1 claim186=1 corr3=1 accept174=1 vaults9=42` yeşil.

## 2. Migration / kod envanteri (kapatışta yerel commitlendi — push YOK)

Kapanış commitleri (bu raporla birlikte): `e38b82e` migrations 184/186–189 (9ffb26d blob-eşliği diff=0 ile doğrulandı) · `be9ea57` gate-review worker + `--kuyruk` · toplu panel/servis katmanı · raporlar. Kanıt arşivi **Git dışıdır** (44 MB, boyut politikası): kalıcı disk kopyası `docs/reports/kanit-2026-12-15-toplu-denetim/`; arşiv içindeki `SHA256SUMS` 541 dosyanın bütünlüğünü kanıtlar. Erişim bilgisi içermez (secret taraması §7).

| Dosya | Kaynak | Rol |
|---|---|---|
| `supabase/migrations/184_toplu_denetim_paketler_arasi.sql` | 9ffb26d'den birebir kopya | Paketler arası toplu denetim temeli |
| `supabase/migrations/186_toplu_denetim_kuyruk_motoru.sql` | 9ffb26d'den birebir kopya | Kuyruk motoru (`gercek` varsayılan duraklatıldı, `test` QA'ya açık), `claim_bulk_gate_tasks`'a `p_kuyruk` (qa_fixture paketleri test kuyruğuna yollar) |
| `supabase/migrations/187_toplu_denetim_gercek_model_ve_yeniden_denetim.sql` | 9ffb26d'den birebir kopya | Kabul-triğerli yeniden denetim + iş/görev varsayılan modeli `evren/qwen3.8-flash-next` |
| `supabase/migrations/188_duzeltme_sonrasi_otomatik_yeniden_denetim.sql` | 9ffb26d'den birebir kopya | İçerik kolonu değişiminde arşivle+reset+skip (yalnız kirli run'lar) |
| `supabase/migrations/189_siniflandirma_yeniden_denetim_waiting.sql` | 9ffb26d'den birebir kopya | Reset'lenmiş adayı panelde `waiting` kümesine sınıflar |
| `src/ai-worker/gate-review/run-bulk-gate-work.ts` | minimal düzeltme | `--kuyruk gercek\|test\|hepsi` (varsayılan `gercek` — prod davranışı değişmez; QA `test` geçti) |

## 3. Yeni zincir sonuçları (PASS)

Hedef aday: **QA-BULK-A3-003** (seeded `answer_mismatch`, anahtar B, gerekçede "doğru cevap A seçeneğidir").

| # | İddia | Sonuç | Ham kanıt |
|---|---|---|---|
| P1 | Toplu düzeltme gönderimi; CEO kapalı → dürüst `recorded`; çift gönderim tek satır | PASS | `logs/run-S8a.jsonl` `duzeltme_tek_istek` (`istek_sayisi=1 acik=1`), shot 30–31 |
| P2 | Öğretmen yanıtı (harici simülasyon, kaynak etiketli) | PASS | `teacher_response` 200 |
| P3 | **Eşzamanlı çift kabul**: iki paralel `admin_accept_candidate_correction` → biri uygular (`already:false`), biri no-op (`already:true`); TEK reset damgası | PASS | `eszamanli_kabul` + `yeniden_denetim_at` tek değerli |
| P4 | 187 etkileri: answer `waiting_solver_1` + solver kolonları NULL + `proposed_answer` B'ye re-key; curr/qual `waiting_reviewer_1`; eski seeded sonuç `pre_reaudit` metadata'sında ARŞİVLİ (`consensus_status=answer_mismatch, solver A/A`) | PASS | `kabul_sonrasi_187_ham`, `05-final.txt` `answer_pre_reaudit` |
| P5 | 189: kabul sonrası A3 panelde "Kontrol bekliyor" (waiting) | PASS | `a3_grup` satırı, shot 32 |
| P6 | **186 motor otomatik planlama**: `isi_ac(denetim, include_test)` → job `kuyruk=test toplam=1` (yalnız A3; A4 dışarıda); tick → kalem `islenen/gorev_acildi`; 3 görev `running`; model `evren/qwen3.8-flash-next` (187 varsayılanı DB şemasında doğrulandı) | PASS | `motor_isi_ac`, `motor_otomatik_plan_ham` |
| P7 | **Gerçek worker + gerçek model**: 6/6 görev `completed`, mükerrer 0; worker kanıt dosyalarında `cli_session_id` + token sayıları; OpenCode `session_v2` kayıtlarında 6 oturum `providerID=evren, model=qwen3.8-flash-next` (başlıklar model çıktısı: "2³ + 2² · 2 sonucu", kalite JSON'u) | PASS | `worker/3-*-kanit.json`, `logs/11-opencode-session-store.txt`, `watch-gates.jsonl` FINAL |
| P8 | Gerçek kapı sonuçları: **answer verified (solver B + B, konf 1.0)** — düzeltilen içerik gerçekten aklandi; curriculum+quality `low_confidence` (R11 açık sorunu — eşiğe dokunulmadı) | PASS | `s8b_gercek_model_kaniti`, `03-gercek-model-kapilari.txt` |
| P9 | Düşük güven → **belgelenmiş insan kararı** (eşik düşürülmedi): 035/037 review RPC `approve` → run'lar `verified`; readiness **%100 Onaya hazır** | PASS | `s8d_rpc_*`, `s8d_a3_readiness`, shot 47 |
| P10 | Toplu onay → kasa: A3 onaylandı, **tek üyelikle `9.Matematik.kolay.13`** kasasına yerleşti (A1/A2→14); ikinci-onay/liste kararlı | PASS | `A3_son_yerlesim_ham`, final üyelik sorgusu (bölüm 6) |
| P11 | **Gecikmiş görev sonucu yeni sürümü doğrulayamaz:** A4 planlandıktan sonra içerik dışarıdan değişti → işlenmemiş görevler model çağrısı YAPMADAN `content_changed` fail-closed ("Plan anından sonra içerik değişti: question_text") | PASS | `S9_gecikmis_sonu_sonrasi_ham`, `logs/12-content_changed-gorev-mesajlari.txt`, A4 kanit dizini (2 görevlik model çağrısı izi yok) |
| P12 | 188 tam çevrim (kirli run üstüne içerik değişimi): `pre_reaudit` arşivi (`solver_1:"A"`), answer `waiting_solver_1`'e reset, `yeniden_denetim_sebebi=icerik_degisti` damgası; 60 sn sonra stabil, sıfır otomatik yeniden plan | PASS | `S9b_188_ham`, `S9b_60sn_sonrasi_ham` |
| P13 | **Worker yeniden başlatma**: yeni worker-id `--once` → "Kuyruk boş", 0 claim; aktif mükerrer görev 0 | PASS | `S9_worker_restart`, `S9_aktif_gorev_mukerrer=temiz(0)` |
| P14 | **Sonsuz döngü yok:** onaylı A3 yeni denetim işine toplanamıyor (`isi_ac toplam=0`); A3'te 1 düzeltme satırı, 0 açık; kabul sonrası yeni görev/kosu üretmedi (6 görev + 3 run sabit) | PASS | `S9_dongu_isi_ac`, `05-final.txt` |

## 4. Gerileme (regresyon) sonuçları — önceki kabul korundu (PASS)

| Senaryo (qabulk15 raporu) | qae2e16 tekrarı | Sonuç |
|---|---|---|
| Filtreleme + toplu seçim | S1 (4 aday, grup filtreleri) | PASS |
| Onaysız kasa önizlemesi fail-closed, buton disabled | S2 (0 aktarılabilir, 4 gerekçeli) | PASS |
| Üç ardışık başlatma + çift tıklama → mükerrer görev yok | S2 (`runs=3 tasks=0 aktif=0`) | PASS |
| Readiness + toplu onay A1/A2; mükerrer soru yok | S3/S3b (`temiz(0)`, liste boşaldı, buton 0) | PASS |
| Tek-secim çift kasa transferi (13/14), "zaten yerleşik" | S4 | PASS |
| Bayat önizleme ile dış yazma → 151 tek-kasa kuralı engeli | S4b (`Aktarım engelli … 151 tek-kasa`) | PASS |
| B paketi fail-closed (0 üyelik) + B3 onay/is_active akışı | S6 | PASS |
| Yetkisiz kullanıcı → /dashboard yönlendirmesi | S7 | PASS |

## 5. BLOCKED / FAIL / bulgular (dürüst ayrım)

| # | Durum | Ayrıntı |
|---|---|---|
| B1 | **BLOCKED (geçici ortama özgü; kok nedeni bu koşuda tam açıklanamadı)** | Aday detay sayfasındaki **UI insan-kararı formu** qae2e16'da sunucu aksiyonunda kırık: `latestRunId` doğrudan tablo SELECT'i yapıyor ve qae2e16'da `authenticated` rolünün üç run tablosunda SELECT yetkisi `f` idi → "Kapı çalışma kaydı bulunamadı" flash'ı (kanıt: `logs/run-S8c.jsonl` — `kaydedildi:false`, `human_decision` null kaldı). **Karşıt kanıt:** aynı ağacın normal zincirini taşıyan main stack DB'sinde (167'ye kadar, salt-okunur kontrol) SELECT yetkisi `t` — bkz. `db/07-b1-grant-kaniti-main-zincir.txt`. Yani eksiklik büyük olasılıkla disposable ortamın kurulum biçimine özgü; **ürün geneli bir kusur BU koşuda kanıtlanamadı**, UI akışının standart zincirde çalışırlığı da bu koşuda test edilmedi. Bu koşuda P9 aynı kimliğin JWT'siyle aynı RPC üzerinden kanıtlandı |
| B2 | OPEN (R11 kararı gereği) | evren kanalında curriculum güveni sistematik düşük (≈0.054) → `low_confidence`; eşik düşürülmedi, "çözüldü" sayılmıyor. Zincir insan kararıyla kapandı |
| B3 | Tasarım gereği dürüst | CEO kart kanalı kapalı → düzeltme `recorded` durumunda kaldı (yanıt harici simülasyon öğretmeniyle verildi) |
| B4 | Not | `admin_toplu_denetim_worker_saglik` kalıbını `run-bulk-gate-work` yazmıyor (yalnız 186 motoru); canlılık kanıtı görev claim/completion + kanit dosyaları + oturum deposuyla verildi (R10 deseni) |
| B5 | Not (artı bulgu) | `subjects` tablosunda service_role SELECT'i reddedildi (42501) → fail-closed davranışı doğru; kimlik psql'den alındı |
| B6 | Not | A4'te 188 ilk düzenlemede bilinçli no-op: run'lar henüz temizdi (`waiting_*`, sonuç yok); ikinci düzenleme kirli sonuç üstünde tam çevrimi tetikledi (P11/P12 ayrımı) |

## 6. İçerik sürümü DB satırları (istem bazlı; staging'de kolon değil, hesaplanan hash)

```
QA-BULK-A3-003 | status=accepted | content_version=98e6d13af9b2df41 | uygulanan=ee0e444d47db33fa
```
Kabul tek sürüm artışı üretti; 187/188 damgaları staging metadata'sında (`yeniden_denetim_at`, `yeniden_denetim_sebebi`). Nihai yerleşim: `13=QA-BULK-A3-003(active)`, `14=QA-BULK-A1-001(active)`, `14=QA-BULK-A2-002(active)`; hepsi `approved`, tek üyelik.

## 7. Kalıcı kanıt konumları

`docs/reports/kanit-2026-12-15-toplu-denetim/` (secret-arındırılmış; JWT/anon/secret/parola desenleri PLACEHOLDER; `creds.txt` KOPYALANMADI; sızıntı taraması script içinde zorunlu):

- `qabulk15/` — önceki 5-kategori kabulün 35 ekran görüntüsü + 18 log + 6 psql anlık görüntüsü
- `qae2e16/shots/` (47), `qae2e16/logs/` (27; watcher jsonl, faz jsonl'leri, oturum deposu çıkarımı, teardown envanteri), `qae2e16/db/` (6 ham anlık görüntü: baseline→final), `qae2e16/worker/` (16 gerçek model istem/kanıt dosyası), `qae2e16/03-fixture.sql`, `qae2e16/scripts/` (tekrar üretilebilirlik: fixtures, personas, worker, driver S1–S9b, watch, teardown)
- Ana makine yedeği: `/tmp/opencode/qa-e2e16/` (geçici — kalıcı olan depo ağacıdır)

## 8. Kapsam disiplini ve teardown

- Ana stack (`supabase_db_yarisma-programi`), `akrev` ve production'a **hiç yazılmadı**; worker yalnız `--kuyruk test` + `qa_fixture=true` paketlerle çalıştı; gerçek 6.786 görev kuyruğu BAŞLATILMADI; test kuyruğu kapanışta `duraklatildi`
- Teardown kanıtı: `logs/20/22-docker-*.txt` farkı **yalnız 12 `*_qae2e16` konteynerini** siler; kalan 14 konteyner (kullanıcının diğer stack'leri) birebir aynı; worker/dev süreçleri 0
- Yerel commitler atıldı (push/deploy YOK; push ayrı kullanıcı iznine tabi). 2 önceden var olan eslint uyarısı kullanıcının kendi çalışması — dokunulmadı.

## 9. Kullanıcı kararına sunulanlar

1. Nihai kabul (bu raporun P1–P14 + regresyon tablosu üzerinden)
2. B1 takip kararı: qae2e16'daki UI insan-kararı formu kırılmasının kök nedeninin normal (CLI/`db push`) kurulumda üreyip üremediğinin ayrıca doğrulanması; üremiyorsa UI akışının standart zincirde bir kez gerçek tarayıcıyla doğrulanması
3. Commit/kapsam kararı: 184/186–189 + worker `--kuyruk` yaması + panel zincirinin tek commit olarak alınıp alınmayacağı
