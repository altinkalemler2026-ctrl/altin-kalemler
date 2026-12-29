"use client"

/**
 * 178 — Haftalık kasa aktarım formu (aday detay). Sunucu bileşeni
 * KasaAktarimBolumu gösterimi çözer; bu client kabuk yalnız çift tıklamayı
 * kısan pending durumu + alt konu seçimini taşır. Karar mantığı YOKTUR.
 */

import { useTransition } from "react"
import type { KasaYerlesimHedefi } from "@/lib/admin/candidate-vault-placement"

export type AktarimEylemi = (formData: FormData) => Promise<void>

export default function KasaAktarimForm({
  action,
  hedef,
  batchId,
  candidatePosition,
}: {
  action: AktarimEylemi
  hedef: KasaYerlesimHedefi
  batchId: string
  candidatePosition: number
}) {
  const [pending, startTransition] = useTransition()

  const dugmeMetni =
    hedef.durum === "soru_pasif"
      ? "Soruyu etkinleştir ve haftalık kasaya yerleştir"
      : hedef.durum === "zaten_yerlesik"
        ? "Yerleşimi tekrar dene (mükerrer engelli, artış 0)"
        : `Haftalık kasaya yerleştir${hedef.kasaKodu ? `: ${hedef.kasaKodu}` : ""}`

  return (
    <form
      action={(formData) => startTransition(() => action(formData))}
      className="mt-4 space-y-3"
    >
      <input type="hidden" name="stagingQuestionId" value={hedef.stagingId} />
      <input type="hidden" name="batchId" value={batchId} />
      <input
        type="hidden"
        name="candidatePosition"
        value={String(candidatePosition)}
      />

      {hedef.altKonuBelirsiz && hedef.altKonuSecenekleri.length > 0 && (
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-gray-700">
            Alt konu (zorunlu — otomatik çözülemedi)
          </span>
          <select
            name="subtopicId"
            required
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
            defaultValue=""
          >
            <option value="" disabled>
              Alt konu seçin
            </option>
            {hedef.altKonuSecenekleri.map((s) => (
              <option key={s.id} value={s.id}>
                {s.ad}
                {s.ilkHafta !== null ? ` (ilk işleme: K${s.ilkHafta})` : ""}
              </option>
            ))}
          </select>
        </label>
      )}

      <button
        type="submit"
        disabled={pending}
        className="inline-flex min-h-[44px] items-center rounded-md bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {pending ? "İşleniyor…" : dugmeMetni}
      </button>
      {hedef.durum === "zaten_yerlesik" && (
        <p className="text-xs text-gray-500">
          Bu soru hedef kasada zaten aktif; tekrar deneme yeni soru veya ikinci
          üyelik oluşturmaz.
        </p>
      )}
    </form>
  )
}
