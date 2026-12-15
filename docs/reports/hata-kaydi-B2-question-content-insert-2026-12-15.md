# Hata / İnceleme Kaydı B2 — `question-content` rolünün INSERT yetkisi (157 yazma matrisi)

- **Tarih:** 15 Aralık 2026 · **Kaynak:** QA-E2E16 (`docs/reports/qa-e2e16-entegre-teslim-dogrulama-2026-12-15.md` §3)
- **Durum:** AÇIK — tasarım gereği, eylem YOK (kullanıcı kararı 2026-12-15)

## Gözlem

qae2e16 koşusunda `question-content` veritabanı rolü, bölüm güncleme
(`update_chapter`) akışında hedef tabloya INSERT girişiminde `permission denied`
aldı. 157_security_hardening yazma matrisi bu rolü bilinçli olarak
**UPDATE-only** tanımlar.

## Değerlendirme

- Yetki eksikliği bir sızıntı değil, 157 güvenlik sertleştirme sözleşmesinin
  beklenen davranışıdır (least privilege).
- Kabul zincirinde INSERT ihtiyacı hiç ortaya çıkmadı: A3 aktarımı `9.Matematik.kolay.13`
  kasasına mevcut RPC'lerle (UPDATE + membership) tek üyeli olarak yazdı.
- Kullanıcı kararı: **UPDATE-only tasarım korunur**; ayrı INSERT akışı
  gerektiren bir ihtiyaç kanıtlanmadıkça değişiklik yapılmaz.

## Tetikleme koşulu (bu kaydın yeniden açılması)

1. Üretim talebi gerçek bir INSERT akışı gerektirirse (ör. yeni satır
   oluşturan bölüm servisi), VEYA
2. Uygulama kodu bir yolda INSERT'e düşerse (log kanıtıyla).

Olası çözüm yönü (şimdiden UYGULANMAZ): dar kapsamlı, tablo+komut bazlı
`GRANT INSERT` + 157 yazma-matrisi hook'uyla kayıt altına alma; genel yetki
verilmez.

## Kanıt

- `docs/reports/kanit-2026-12-15-toplu-denetim/qae2e16/logs/` (permission denied
  satırları), `db/` ACL dökümü; 157 yazma matrisi: `supabase/migrations/157_security_hardening.sql`.
