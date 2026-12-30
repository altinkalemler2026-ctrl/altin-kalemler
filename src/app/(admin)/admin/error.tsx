"use client"

/**
 * AK-17 — Admin route grubu hata sınırı.
 *
 * Alt yollardaki beklenmedik hatalar kullanıcıya ham stack/DB metni ile
 * değil, güvenli Türkçe karşılamayla gösterilir. Ham hata yalnız konsola
 * yazılır (sunucu günlüğü ayrıca App Router tarafından tutulur).
 */

import { useEffect } from "react"

export default function AdminError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useEffect(() => {
    console.error("Admin paneli hata sınırı", error)
  }, [error])

  return (
    <main className="mx-auto max-w-3xl p-6">
      <div
        role="alert"
        className="rounded-2xl border border-gray-200 bg-white p-8 shadow-sm"
      >
        <h1 className="text-2xl font-bold text-gray-900">
          Bu bölüm şu anda açılamadı
        </h1>
        <p className="mt-3 text-sm text-gray-600">
          Beklenmedik bir sorun oluştu. Verileriniz etkilenmedi; tekrar
          deneyebilirsiniz. Sorun sürerse teknik ekibe bildirin.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={reset}
            className="rounded-xl bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-teal-800"
          >
            Tekrar dene
          </button>
          <a
            href="/admin"
            className="inline-flex items-center rounded-xl px-5 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-100"
          >
            Yönetici Özeti&apos;ne dön
          </a>
        </div>
      </div>
    </main>
  )
}
