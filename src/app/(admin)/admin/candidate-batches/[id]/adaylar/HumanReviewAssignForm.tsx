"use client"

/**
 * AK-BULK-REVIEW-01 — Görev atama formu (client adaptör).
 *
 * Yalnız GÖREV ATAR: süre/özgünlük değerlendirme formu DEĞİLDİR.
 * İnceleme gönderimleri mevcut GatePanel "Gönderimi KayDet" formlarıyla
 * (035/036 submit_* RPC'leri) yapılır; bu bileşenin o yüzeylere yolu
 * yoktur — tek bağlantısı `assignHumanReviewTasksAction`'dır.
 */

import { useActionState } from "react"
import {
  assignHumanReviewTasksAction,
  type HumanReviewAssignResult,
} from "./human-review-actions"
import type { ReviewerCandidate } from "@/lib/admin/human-review-tasks"

interface AssignState {
  result: HumanReviewAssignResult | null
  error: string | null
}

async function runAssign(_prev: AssignState, formData: FormData): Promise<AssignState> {
  try {
    const result = await assignHumanReviewTasksAction(formData)
    return { result, error: null }
  } catch {
    return {
      result: null,
      error: "Atama şu anda tamamlanamadı. Lütfen tekrar deneyin.",
    }
  }
}

export interface HumanReviewAssignFormProps {
  batchId: string
  reviewers: ReviewerCandidate[]
  /** Açık görev satırları (sunucuda türetilir; istemci veri üretmez). */
  rows: Array<{
    taskKey: string
    label: string
    gateLabel: string
    slotLabel: string
    assignedTo: string | null
  }>
}

export default function HumanReviewAssignForm({
  batchId,
  reviewers,
  rows,
}: HumanReviewAssignFormProps) {
  const [state, formAction, pending] = useActionState(runAssign, {
    result: null,
    error: null,
  })

  if (rows.length === 0) {
    return (
      <p className="mt-2 text-sm text-neutral-400" role="status">
        Atanabilir açık insan inceleme görevi yok.
      </p>
    )
  }

  return (
    <form action={formAction} className="mt-4 space-y-3">
      <input type="hidden" name="batchId" value={batchId} />
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">
          Atanacak görevler (henüz atanmamış veya devredilecek)
        </legend>
        <ul className="grid gap-1">
          {rows.map((row) => (
            <li key={row.taskKey} className="flex items-center gap-2 text-sm">
              <label className="flex min-h-[44px] items-center gap-2">
                <input
                  type="checkbox"
                  name="taskKeys"
                  value={row.taskKey}
                  className="h-4 w-4"
                />
                <span className="font-mono text-xs">{row.label}</span>
                <span className="rounded bg-neutral-700 px-1.5 py-0.5 text-xs">
                  {row.gateLabel}
                </span>
                <span className="text-xs text-neutral-400">{row.slotLabel}</span>
                {row.assignedTo && (
                  <span className="text-xs text-amber-400">
                    (şu an: {row.assignedTo})
                  </span>
                )}
              </label>
            </li>
          ))}
        </ul>
      </fieldset>

      <label className="grid gap-1 text-sm">
        <span className="font-medium">İnceleyici</span>
        <select
          name="assigneeId"
          required
          defaultValue=""
          className="min-h-[44px] rounded-md border border-neutral-700 bg-neutral-900 px-2 text-sm"
        >
          <option value="" disabled>
            İnceleyici seçin
          </option>
          {reviewers.map((reviewer) => (
            <option key={reviewer.assigneeId} value={reviewer.assigneeId}>
              {reviewer.assigneeName}
            </option>
          ))}
        </select>
      </label>

      <p className="text-xs text-neutral-400">
        Bağımsızlık kuralı: aynı kişi bir sorunun birinci ve ikinci
        inceleme slotuna atanamaz; kural sunucuda zorlanır. Atama yalnız
        görevi gösterir — değeri girmez.
      </p>

      <button
        type="submit"
        disabled={pending}
        className="min-h-[44px] rounded-md bg-amber-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
      >
        {pending ? "Atanıyor…" : "Seçili Görevleri Ata"}
      </button>

      {state.error && (
        <p role="alert" className="text-sm text-red-400">
          {state.error}
        </p>
      )}

      {state.result && (
        <div className="space-y-2" aria-live="polite">
          <p className="text-sm font-medium">{state.result.message}</p>
          <ul className="grid gap-1">
            {state.result.results.map((row, index) => (
              <li
                key={`${row.stagingQuestionId}-${row.gateKey}-${row.reviewerNumber}-${index}`}
                className="rounded border border-neutral-700 p-2 text-sm"
              >
                <span className="font-mono text-xs text-neutral-400">
                  {row.stagingQuestionId.slice(0, 8)}…
                </span>
                <span className="ml-2 rounded bg-neutral-700 px-1.5 py-0.5 text-xs">
                  {row.message}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </form>
  )
}
