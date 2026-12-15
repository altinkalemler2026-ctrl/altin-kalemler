"use client"

/**
 * AK-BULK-READINESS-01 — "Seçilenlerin Hazırlığını Değerlendir" adaptör
 * bileşeni. Mevcut bileşenlere (BulkControlPanel vb.) DOKUNMAZ; paket
 * detay/aday listesi sayfasına tek satırla monte edilir (montaj talimatı
 * AK-BULK-READINESS-01 raporundadır — WIP koruması nedeniyle otomatik
 * bağlanmadı).
 *
 * Güvenlik: değerlendirme yalnız sunucu aksiyonu `evaluateBulkReadinessAction`
 * üzerinden yapılır; buradan hiçbir karar/onay/kasa işlevi çağrılamaz.
 * İki adımlı kalıp (BulkControlPanel'deki toplu onayla aynı UX sözleşmesi):
 * "Değerlendir" tek başına YAZMAZ; "Değerlendirmeyi başlat" onay adımı
 * olmadan RPC gitmez.
 */

import { useActionState } from "react"
import {
  evaluateBulkReadinessAction,
  type BulkReadinessResult,
} from "./bulk-readiness-actions"

export interface BulkReadinessPanelProps {
  batchId: string
  /** Değerlendirilecek aday staging kimlikleri (sayfa sunucudan türetir). */
  candidateIds: string[]
  /** Aday konumu/etiketi — panel yalnız gösterim için kullanır. */
  labels?: Record<string, string>
}

interface PanelState {
  result: BulkReadinessResult | null
  error: string | null
}

async function runEvaluation(
  _prev: PanelState,
  formData: FormData
): Promise<PanelState> {
  try {
    const result = await evaluateBulkReadinessAction(formData)
    return { result, error: null }
  } catch {
    return {
      result: null,
      error: "Değerlendirme şu anda tamamlanamadı. Lütfen tekrar deneyin.",
    }
  }
}

const STATUS_LABELS: Record<string, string> = {
  evaluated: "Değerlendirildi",
  failed: "Hata",
  rejected: "Kapsam dışı",
}

const READINESS_LABELS: Record<string, string> = {
  ready_for_human_review: "Onaya hazır",
  human_review_required: "İnsan denetimi bekliyor",
  blocked: "Bloke",
  rejected: "Reddedilmiş",
  already_promoted: "Zaten onaylı",
  not_ready: "Hazır değil",
}

export default function BulkReadinessPanel({
  batchId,
  candidateIds,
  labels,
}: BulkReadinessPanelProps) {
  const [state, formAction, pending] = useActionState(runEvaluation, {
    result: null,
    error: null,
  })

  if (candidateIds.length === 0) {
    return (
      <section className="mt-6 rounded-lg border border-neutral-800 p-4">
        <h2 className="text-lg font-semibold">Toplu Hazırlık Değerlendirmesi</h2>
        <p className="mt-2 text-sm text-neutral-400">
          Değerlendirilecek aday yok.
        </p>
      </section>
    )
  }

  const result = state.result

  return (
    <section
      aria-labelledby="bulk-readiness-heading"
      className="mt-6 rounded-lg border border-neutral-800 p-4"
    >
      <h2 id="bulk-readiness-heading" className="text-lg font-semibold">
        Toplu Hazırlık Değerlendirmesi
      </h2>
      <p className="mt-2 text-sm text-neutral-400">
        Seçili {candidateIds.length} adayın hazırlığı, tek tek kanonik kapı
        motoruyla (cevap, müfredat, süre, özgünlük, kalite) yeniden
        değerlendirilir. Bu işlem soruları onaylamaz, yayınlamaz ve kasaya
        yazmaz; eksik insan denetimleri aday bazında gerekçe olarak görünür.
      </p>

      <form action={formAction} className="mt-4">
        <input type="hidden" name="batchId" value={batchId} />
        {candidateIds.map((id) => (
          <input key={id} type="hidden" name="candidateIds" value={id} />
        ))}
        <button
          type="submit"
          disabled={pending}
          className="min-h-[44px] rounded-md bg-amber-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
        >
          {pending ? "Değerlendiriliyor…" : "Değerlendirmeyi Başlat"}
        </button>
      </form>

      {state.error && (
        <p role="alert" className="mt-3 text-sm text-red-400">
          {state.error}
        </p>
      )}

      {result && (
        <div className="mt-4" aria-live="polite">
          <p className="text-sm font-medium">{result.message}</p>
          <ul className="mt-3 grid gap-2">
            {result.results.map((row) => (
              <li
                key={row.stagingQuestionId}
                className="rounded border border-neutral-700 p-2 text-sm"
              >
                <span className="font-mono text-xs text-neutral-400">
                  #{row.candidatePosition ?? "?"}{" "}
                  {labels?.[row.stagingQuestionId] ?? row.stagingQuestionId}
                </span>
                <span className="ml-2 rounded bg-neutral-700 px-1.5 py-0.5 text-xs">
                  {STATUS_LABELS[row.status] ?? row.status}
                </span>
                {row.readinessStatus && (
                  <span className="ml-2 rounded bg-neutral-700 px-1.5 py-0.5 text-xs">
                    {READINESS_LABELS[row.readinessStatus] ?? row.readinessStatus}
                    {row.readinessScore !== null
                      ? ` · ${(row.readinessScore * 100).toFixed(0)}%`
                      : ""}
                  </span>
                )}
                <p className="mt-1 text-neutral-300">{row.message}</p>
                {row.blockers.length > 0 && (
                  <p className="mt-1 text-xs text-amber-400">
                    Bekleyen: {row.blockers.join(", ")}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
