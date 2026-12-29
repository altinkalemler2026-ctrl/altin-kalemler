# drafts/ — duran taslak klasörü

Bu klasör bir zamanlar uygulanmamış migration taslaklarını ve QA yardımcı
dosyalarını barındırıyordu. AK-12 temizliği (2026-12-28) sonrası durum:

## Silinenler (doğrulanmış, güvenli)

- `ak-sec-answer-01/155_sec1_answer_key_acl.sql` ve
  `ak-sec-answer-02/156_sec1b_questions_answer_key_hardening.sql` —
  uygulanmış `supabase/migrations/155/156` ile **bayt bayt aynı** olduğu
  `diff -q` ile doğrulandı; kopya borcu kapatıldı.
- `ak-aday-duzeltme-173-duplicate/173_candidate_duzeltme_istegi.sql.SUPERSEDED`
  — 173 çakışması `174_aday_duzeltme_kabul_ve_gonderim_anahtari.sql` ile
  çözüldü; dosya SUPERSEDED işaretliydi (geçmişi `hata-kaydi-MIGREPRO`
  raporunda ve git geçmişinde duruyor).

## Kalanlar (bilerek korundu)

- `ak-weekly-placement-171/` — QA test dosyaları; **migration 199'un başlık
  yorumu bu dizindeki yolları referans gösteriyor** (171c anlatısı). Yolu
  taşımak migration tarihçesindeki referansları kırardı.
- `ak-quota-subject-01/rollback_165*.sql` — uygulanmış 165 için çalıştırılabilir
  geri-alım koşum dosyaları; `docs/rollbacks/` geleneğinin canlı operasyon
  karşılığı olarak tutuluyor.

Yeni taslak migration buraya değil, QA'sı tamamlanınca doğrudan
`supabase/migrations/` zincirine eklenir (append-only ilke).
