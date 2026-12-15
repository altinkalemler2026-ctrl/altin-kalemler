# Hata Kaydı B1 — İnsan kararı formu izole ortamda kırığı — **KAPATILDI (PASS)**

- **Tarih:** 16 Aralık 2026 · **Durum:** KAPATILDI — ürün hatası değil, **harness/ortam artefaktı**
- **Önceki:** QA-E2E16 raporu §3 B1 (qae2e16'da `permission denied for table ai_curriculum_fit_runs`)
- **Kabul kuralı:** RPC başarısı UI kabulü sayılmamıştı; bu kayıt gerçek tarayıcı koşusuyla kapandı.

## 1. Kök neden (kanıtlı): tabloyu üreten rol

| Ortam | zincir uygulama rolü | `ai_curriculum_fit_runs` owner | `authenticated` SELECT | UI formu |
|---|---|---|---|---|
| Ana (kanonik) stack | CLI (supabase_admin) | supabase_admin | **t** | çalışıyor |
| qae2e16 (QA-E2E16) | harness psql `-U postgres` | postgres | **f** | kırık |
| qae2e17 (bu kayıt) | psql `-U supabase_admin` | supabase_admin | **t** (`authenticated=arwd/supabase_admin`) | **çalışıyor** |

034–037 dönemi GRANT'larının ACL üretimi tablo sahibinin oluşturma bağlamına bağlı; `postgres`
süper-kullanıcısıyla elle kurulan harness zincirinde `authenticated` GRANT'ları oluşmadı.
Aynı SQL dosyaları, tek fark oluşturucu rol. Kanıt: `kanit-2026-12-15-toplu-denetim/qae2e17/logs/b1-grant.txt`
vs `qae2e16/db/07-b1-grant-kaniti-main-zincir.txt`.

## 2. qae2e17 gerçek tarayıcı koşusu (PASS)

- Ortam: benzersiz disposable stack `qae2e17` (portlar 60541–60549, Next dev 127.0.0.1:3117),
  kanonik zincir + paket migration'ları (184/186–189), fixture yeniden üretimi, gotrue admin
  kişilikleri (parolalar yalnız 0600 dosyada, arşivlenmedi).
- Akış: gerçek Chromium girişi → toplu panel → A1 detay (curr `low_confidence`, insan kararı bekliyor)
  → **form açıldı** → `approve` seçildi → Kaydet → sunucu aksiyonu **POST 200** → sayfa
  “kaydedildi”.
- DB doğrulaması: `decision=approve reviewed=true status=verified`
  (`qae2e17/db/01-insan-karari-db-dogrulama.txt`, shot'lar `qae2e17/shots/01–04`).
- Sonuç: **PASS — B1 kapandı.** Ürün kodunda/RLS'te kusur yok; hiçbir güvenlik kuralı gevşetilmedi.

## 3. Kalıcı QA harness kuralı (bulgu)

Disposable ortam zincirleri **supabase_admin** rolüyle kurulmalı (`psql -U supabase_admin -d postgres`);
`postgres` ile kurulan env'lerde admin-UI okumaları yanıltıcı FAIL üretir. Bu kural QA script'lerine
işlendi (`qae2e17/scripts/`).

## 4. Yan bulgular — yeni açık kayıt: zincir yeniden-üretilebilirlik borcu

qae2e17 kurulumunda HEAD'e commitli 157_sec2/158/159/161 dosyaları **taze zincirde** fail-closed
sondalarında patladı (ana DB'nin tarihsel drift durumuna kalibre sayı eşitlikleri; 21 migration'ın
kendini `schema_migrations`a kaydetmesi CLI migrate ile duplicate-key çakışması). Ortamda kayıtlı
sapmalarla aşıldı (liste: `qae2e17/logs/skip-list.txt` + iki yönlü-tolerans sondası). Ürün koduna
dokunulmadı; repo zincirinin taze kurulumda CI dışında üretime alınamaması **yeni inceleme
konusu** olarak raporlandı (BU teslimat kapsamında değiştirilmedi).
