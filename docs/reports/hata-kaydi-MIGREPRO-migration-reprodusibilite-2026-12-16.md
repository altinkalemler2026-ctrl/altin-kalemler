# İnceleme Kaydı — Migration zincirinin taze kurulumda yeniden-üretilememesi (yeniden-üretilebilirlik borcu)

- **Tarih:** 16 Aralık 2026 · **Durum:** AÇIK (QA-E2E16 kapanışında raporlandı; bu teslimat kapsamında DEĞİŞİKLİK YAPILMADI)
- **Kaynak:** qae2e17 disposable ortam kurulumu (`docs/reports/kanit-2026-12-15-toplu-denetim/qae2e17/`)

## Bulgular

1. **CLI migrate çakışması:** 21 migration dosyası kendisini `supabase_migrations.schema_migrations`
   a kaydediyor (squash-çağı konvansiyonu). Supabase CLI v3 kendi history INSERT'ini de yaptığı için
   `supabase start`/`db push` taze zincirde `duplicate key (version)=(142)` ile ölüyor.
   CI ancak history bootstrap commit'iyle (baf0608) geçebiliyor.
2. **Drift'e kalibre fail-closed sondalar:** 157_sec2 / 158 / 159 / 161 içindeki sayı eşitliği
   sondaları ("yazılabilir tablo == yazma politikalı tablo", "GUARD_159 K1–K42", FINAL_161) ana DB'nin
   tarihsel durumuna kalibre; bugünkü dosyalarla SIFIRDAN kurulmuş zincirde 62≠63 vb. ile patlıyor
   (sondalar dinamik; üretilen ACL/rol bağlamı tarihsel drift nedeniyle farklı).
3. **Numara mükerrerliği:** working tree'de iki `173_*.sql` (173_aday_duzeltme_gorevi +
   173_candidate_duzeltme_istegi) — CLI sürüm sıralamasında belirsizlik; qae2e17 kopyasında
   birleştirilerek uygulandı.
4. **159/162'de `polroles @> oid[]` operatör hatası** bazı koşullarda (regrole cast bağlamı)
   ortaya çıkabiliyor.

## Etki

- Ana/production DB'lerinde semptom yok (zincir tarihsel olarak doğru durumda).
- Yeni kurulum (yeni geliştirici, yeni hosted proje, felaket kurtarma) bugünkü dosyalarla MÜMKÜN DEĞİL.
- QA disposable kurulumları rol/skip hileleri gerektiriyor (qae2e17 sapma listesi: `qae2e17/logs/skip-list.txt`).

## Öneri (ürün kararı bekliyor — bu kayıt kod değiştirmez)

a) kendini-kaydeden 21 dosyada history INSERT'lerini `ON CONFLICT DO NOTHING` yerine CLI-uyumlu kalıba
taşıma veya CLI'nin `--dry-run` dışı akışından muaf tutma; b) sondaları mutlak sayı yerine
kapsam-temelli assert'lere çevirme (yeni migration eklendikçe kırılganlık); c) 173 mükerrerini
numara düzeltme politikasıyla tek dosyaya indirme (yalnız açık kullanıcı onayıyla).

## Kanıt

`qae2e17/logs/chain*.log` (her patlama + ATLANDI kayıtları), `logs/skip-list.txt`,
`logs/docker-before/after-stop.txt`.
