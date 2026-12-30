/**
 * AK-17 — Admin route grubu yükleme durumu.
 *
 * (admin)/admin altına konur; panelin tüm alt yolları (soru bankası, aday
 * paketleri, operasyon, denetim, kullanıcılar…) veriyi sunucuda çektiği
 * için geçişlerde iskelet gösterilir. Route'a özel yükleme metadatası
 * gerekmez: App Router bu dosyayı otomatik kullanır.
 */
export default function AdminLoading() {
  return (
    <main
      className="mx-auto max-w-6xl animate-pulse p-4 sm:p-6"
      aria-busy="true"
      aria-live="polite"
    >
      <span className="sr-only">Sayfa yükleniyor…</span>
      <div className="h-8 w-64 rounded bg-gray-200" />
      <div className="mt-2 h-4 w-96 max-w-full rounded bg-gray-100" />
      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-24 rounded-xl bg-gray-100" />
        ))}
      </div>
      <div className="mt-6 space-y-3">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="h-12 rounded-xl bg-gray-50" />
        ))}
      </div>
    </main>
  )
}
