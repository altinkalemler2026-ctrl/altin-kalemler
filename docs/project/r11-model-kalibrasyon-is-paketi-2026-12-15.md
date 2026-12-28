# R11 — Model Kalibrasyonu, Token Ölçümü ve Ölçeklenebilirlik İş Paketi

- **Tarih:** 15 Aralık 2026 · **Durum:** BAŞLADI (yalnız plan + mevcut kanıt enenvanteri; analiz koşuları bir sonraki oturumda)
- **Üst paket:** QA-E2E16 kapanışı (`docs/reports/qa-e2e16-entegre-teslim-dogrulama-2026-12-15.md` §3 R11)
- **Değişmez kısıtlar:** mevcut kalite/eşik değerleri DÜŞÜRÜLMEZ; çalışan motor
  (186/187/188 zinciri, gate worker) YENİDEN YAZILMAZ; 6.786 görevlik gerçek
  kuyruk `duraklatildi` kalır; ana/akrev/production DB'lerine yazılmaz; tüm
  ölçümler benzersiz ad/portlu disposable ortamda, `test` kuyruğu ve
  qa_fixture verisiyle yapılır.

## 1. Açık sorular (öncelik sırası)

| # | Soru | Mevcut kanıt / gözlem |
|---|---|---|
| R11.1 | Müfredat kapısında (curr) güven neden 0,054? Model bilinçli mi temkinli, prompt mu bağlam kıt, parser mı güveni yanlış alanlıyor? | E2E A3 koşusu: curr `low_confidence` (konf 0,054) — kanıt: `docs/reports/kanit-2026-12-15-toplu-denetim/qae2e16/worker/*-kanit.json` + db dökümü |
| R11.2 | R10'da kalite güveni 0,907 iken son E2E'de kalite neden `low_confidence`? Skor (0,915) ile güven alanlarının karışımı mı, yoksa gerçek dağılım kayması mı? | R10: `docs/reports/toplu-denetim-teslim-2026-12-11.md` §9; E2E §3 |
| R11.3 | Eşikler etiketli veri üzerinde kalibre edilmiş mi? Yanlış kabul (false accept) ve yanlış ret (false reject) oranları nedir? | Etiketli altın set YOK — oluşturulacak |
| R11.4 | Token sayacı doğru mu? Görev başına maliyet ve süre ne; eşzamanlılık ölçekleniyor mu? | worker `*-kanit.json` token alanları (6 gerçek koşu) — henüz bağımsız ölçümle kıyaslanmadı |
| R11.5 | CEO bağlantısının mevcut durumu belgelenmiş mi? | 170/175 migration'ları + `recorded` durumu; entegrasyon henüz canlı değil |

## 2. Yöntem

1. **Altın set:** 9–12. sınıf matematikten, insan etiketli (kabul/ret + gerekçe)
   en az 60 soruluk dengeli set (vault'taki onaylılar + kasıtlı bozuk varyantlar:
   anahtar yanlış, çeldirici zayıf, müfredat dışı kazanım). Etiketler
   `qa_fixture` paketlerde, disposable DB'de.
2. **Koşu:** `--kuyruk test` worker'ı ile curr/qual/solver kapıları altın set
   üzerinde N=3 tekrarlı çalıştırılır (determinizm/varsayım ölçümü).
3. **Kalibrasyon analizi:** güven dağılımları, skor↔güven korelasyonu,
   eşik-matriksi (eşik Sabit; yalnız PR-eğrisi RAPORLANIR, eşik değişimi ürün
   kararı olarak ayrıca önerilir), FP/FN oranları.
4. **Token/maliyet/süre:** worker `*-kanit.json` token sayıları bağımsız
   tokenizer (aynı model kartili) ile kıyaslanır; görev başına token·fiyat ve
   p50/p95 süre; eşzamanlı 2/4 worker ile throughput ve kuyruk-adil paylaşım
   (186 claim) testi.
5. **CEO durumu:** mevcut akış diyagramı (düzeltme isteği → `recorded` →
   öğretmen yanıtı → kabul → 187/188 yeniden denetim), 170/175 rolü, canlı
   bağlantı yaklaşıncaya kadar `recorded`'ın "tamamlandı" gösterilmeyeceği
   sözleşmesinin teyidi.

## 3. Kabul kriterleri

- R11.1 için tek cümlelik kök neden + kod/prompt referansı; eşik dokunulmadan
  doğrulanmış düzeltme önerisi.
- R11.2 için R10–E2E farkını açıklayan sayısal kanıt (aynı girdi/ farkli girdi
  ayrımıyla).
- Altın set koşusunda FP/FN oranları ve kalibrasyon tablosu raporlanmış.
- Token sayacı sapma yüzdesi + görev başına maliyet/süre tablosu.
- CEO durum belgesi (`docs/project/ceo-baglanti-durumu.md`) güncel zincirle birebir.
- Rapor: `docs/reports/r11-model-kalibrasyon-<tarih>.md`; PASS/FAIL/BLOCKED ayrımı.

## 4. Kapsam dışı

Eşik indirme, model değişimi (ürün kararı), prompt mimicisi dışında motor
davranışı değişikliği, gerçek kuyruğa dokunma, push/deploy.
