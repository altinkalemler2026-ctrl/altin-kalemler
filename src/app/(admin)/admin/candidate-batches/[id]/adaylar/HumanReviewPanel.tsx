/**
 * AK-BULK-REVIEW-01 — Paket bazlı insan inceleme görev paneli (sunucu).
 *
 * Görevi: süre + özgünlük kapılarının AÇIK insan slotlarını tek ekranda
 * göstermek, yöneticiye inceleyici atama imkânı vermek, inceleyiciye
 * kendi görevlerini listelemek. Yönetici burada HİÇBİR değerlendirme
 * formu doldurmaz; gönderimler aday detay sayfasındaki mevcut GatePanel
 * formlarındadır (panel yalnız derin bağlantı verir).
 *
 * Güvenlik:
 *  - Tüm veriler migration 168 (taslak) RPC'lerinden gelir; RPC'ler
 *    yetkiyi fail-closed doğrular, incelemeci-yönetici ayrımını sunucuda
 *    uygular (yönetici olmayan yalnız kendi görevlerini görür).
 *  - Panel hiçbir submit_* / onay / kasa fonksiyonu ÇAĞIRMAZ.
 *  - İkinci inceleyici birincinin sonucunu görmez: 126 detay RPC'si
 *    slot-bazlı ham değeri zaten döndürmez; bu panel de döndürmez.
 */

import Link from "next/link"
import { createClient } from "@/lib/supabase/server"
import type { BulkCandidateRow } from "@/lib/admin/bulk-gate-control"
import {
  HUMAN_REVIEW_GATE_LABELS,
  humanReviewDemandOf,
  humanReviewLabel,
  mapHumanReviewSummary,
  mapHumanReviewTaskList,
  mapReviewerCandidates,
  type HumanReviewGateKey,
  type HumanReviewSummary,
  type HumanReviewTaskRow,
  type ReviewerCandidate,
} from "@/lib/admin/human-review-tasks"
import HumanReviewAssignForm from "./HumanReviewAssignForm"

type GenericRpc = (
  functionName: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message: string } | null }>

export interface HumanReviewPanelProps {
  batchId: string
  /** Sayfanın sunucuda ürettiği aday anlık görüntüsü (tek doğruluk kaynağı). */
  candidates: BulkCandidateRow[]
  /** Görev listesi sayfası (1 tabanlı; sayfa URL parametresinden gelir). */
  taskPage?: number
}

const SLOT_LABELS: Record<1 | 2, string> = {
  1: "1. bağımsız gözden geçiren",
  2: "2. bağımsız gözden geçiren",
}

const TASK_STATUS_LABELS: Record<string, string> = {
  assigned: "Atanmış",
  completed: "Tamamlandı",
  cancelled: "Devredildi",
}

async function permissionTriple(rpc: GenericRpc): Promise<{
  canAssign: boolean
  canRead: boolean
}> {
  const ask = async (code: string) => {
    const { data, error } = await rpc("teacher_review_admin_has_permission", {
      p_permission_code: code,
    })
    return !error && data === true
  }
  const [aiManage, approve, edit] = await Promise.all([
    ask("ai.manage"),
    ask("questions.approve"),
    ask("questions.edit"),
  ])
  return {
    canAssign: aiManage || approve,
    canRead: aiManage || approve || edit,
  }
}

function gateDeepLink(batchId: string, position: number | null): string {
  const query = position === null ? "" : `?candidate=${position + 1}`
  return `/admin/candidate-batches/${batchId}${query}`
}

export default async function HumanReviewPanel({
  batchId,
  candidates,
  taskPage = 1,
}: HumanReviewPanelProps) {
  const supabase = await createClient()
  const rpc = supabase.rpc.bind(supabase) as unknown as GenericRpc

  const { canAssign, canRead } = await permissionTriple(rpc)
  if (!canRead) {
    // Sayısal yetki yoksa panel hiçbir veri çekmez (fail-closed; RPC'ler
    // zaten reddederdi — burada tur gereksiz çağrı da yapılmaz).
    return null
  }

  const taskListRpc = await rpc("list_human_review_tasks", {
    p_batch_id: batchId,
    p_scope: "all",
    p_page: Math.max(1, taskPage),
    p_limit: 200,
  })
  const tasks = taskListRpc.error
    ? null
    : mapHumanReviewTaskList(taskListRpc.data)

  let summary: HumanReviewSummary | null = null
  let reviewers: ReviewerCandidate[] = []
  if (canAssign) {
    const [summaryRpc, reviewersRpc] = await Promise.all([
      rpc("human_review_package_summary", { p_batch_id: batchId }),
      rpc("human_review_reviewer_candidates", {}),
    ])
    summary = summaryRpc.error ? null : mapHumanReviewSummary(summaryRpc.data)
    reviewers = reviewersRpc.error ? [] : mapReviewerCandidates(reviewersRpc.data)
  }

  // Açık slotları sunucudaki aday anlık görüntüsünden türet (istemci
  // veri üretmez); ataması zaten yapılmış slotları işaretle.
  const assignedOpen = new Map<string, HumanReviewTaskRow>()
  for (const row of tasks?.items ?? []) {
    if (row.status === "assigned") {
      assignedOpen.set(
        `${row.stagingQuestionId}|${row.gateKey}|${row.reviewerNumber}`,
        row
      )
    }
  }

  interface OpenRow {
    taskKey: string
    label: string
    gateLabel: string
    slotLabel: string
    assignedTo: string | null
    link: string
  }
  const openRows: OpenRow[] = []
  for (const candidate of candidates) {
    if (
      candidate.stagingStatus === "rejected" ||
      candidate.stagingStatus === "promoted"
    ) {
      continue
    }
    for (const demand of humanReviewDemandOf(candidate)) {
      for (const slot of demand.openSlots) {
        const taskKey = `${candidate.stagingQuestionId}|${demand.gate}|${slot}`
        const assigned = assignedOpen.get(taskKey)
        openRows.push({
          taskKey,
          label: candidate.clientQuestionId ?? `Aday ${candidate.candidatePosition}`,
          gateLabel: HUMAN_REVIEW_GATE_LABELS[demand.gate as HumanReviewGateKey],
          slotLabel: SLOT_LABELS[slot],
          assignedTo: assigned?.assigneeName ?? null,
          link: gateDeepLink(batchId, candidate.candidatePosition),
        })
      }
    }
  }

  const taskRows = tasks?.items ?? []
  const totalPages = tasks ? Math.max(1, Math.ceil(tasks.total / tasks.limit)) : 1

  return (
    <section
      aria-labelledby="human-review-heading"
      className="mt-6 rounded-lg border border-neutral-800 p-4"
    >
      <h2 id="human-review-heading" className="text-lg font-semibold">
        İnsan İnceleme Görevleri
      </h2>
      <p className="mt-2 text-sm text-neutral-400">
        Çözüm Süresi ve Özgünlük kapılarının bekleyen bağımsız inceleme
        görevleri burada izlenir. Atama yalnız görevi gösterir; gerçek
        ölçüm ve taramalar aday sayfasındaki mevcut formlarla, ayrı
        gerçek kişiler tarafından girilir. Aynı kişi bir sorunun iki
        bağımsız slotunu dolduramaz (sunucu kuralı).
      </p>

      {summary && (
        <dl className="mt-4 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
          {[
            { term: "Açık aday", value: summary.candidatesOpenTotal },
            { term: "Otomatik kontrolü ilerleyen", value: summary.automationStarted },
            { term: "Süre bekleyen", value: summary.solveTime.open + summary.solveTime.second },
            { term: "Süre tamamlanan", value: summary.solveTime.verified },
            { term: "Özgünlük bekleyen", value: summary.originality.open + summary.originality.second },
            { term: "Özgünlük tamamlanan", value: summary.originality.verified },
            { term: "Atanmış görev", value: summary.assignments.assigned },
            { term: "Onaya hazır", value: summary.readyForApproval },
          ].map((item) => (
            <div
              key={item.term}
              className="rounded border border-neutral-700 p-2"
            >
              <dt className="text-xs text-neutral-400">{item.term}</dt>
              <dd className="text-lg font-semibold">{item.value}</dd>
            </div>
          ))}
        </dl>
      )}

      {canAssign && (
        <HumanReviewAssignForm
          batchId={batchId}
          reviewers={reviewers}
          rows={openRows.map((row) => ({
            taskKey: row.taskKey,
            label: row.label,
            gateLabel: row.gateLabel,
            slotLabel: row.slotLabel,
            assignedTo: row.assignedTo,
          }))}
        />
      )}

      <h3 className="mt-6 text-base font-semibold">
        {tasks?.restrictedToSelf ? "Benim Görevlerim" : "Görev Listesi"}
      </h3>
      {tasks && tasks.total > 0 ? (
        <>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[640px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-neutral-700 text-left text-xs text-neutral-400">
                  <th className="py-2 pr-3">Aday</th>
                  <th className="py-2 pr-3">Kapı</th>
                  <th className="py-2 pr-3">Slot</th>
                  <th className="py-2 pr-3">İnceleyici</th>
                  <th className="py-2 pr-3">Görev</th>
                  <th className="py-2">Kapı durumu</th>
                </tr>
              </thead>
              <tbody>
                {taskRows.map((row) => (
                  <tr
                    key={row.assignmentId}
                    className="border-b border-neutral-800"
                  >
                    <td className="py-2 pr-3">
                      <Link
                        href={gateDeepLink(batchId, row.candidatePosition)}
                        className="text-amber-400 underline hover:text-amber-300"
                      >
                        {row.clientQuestionId ?? row.stagingQuestionId.slice(0, 8)}
                      </Link>
                    </td>
                    <td className="py-2 pr-3">
                      {HUMAN_REVIEW_GATE_LABELS[row.gateKey]}
                    </td>
                    <td className="py-2 pr-3">{SLOT_LABELS[row.reviewerNumber]}</td>
                    <td className="py-2 pr-3">{row.assigneeName}</td>
                    <td className="py-2 pr-3">
                      {TASK_STATUS_LABELS[row.status] ?? row.status}
                    </td>
                    <td className="py-2">
                      {humanReviewLabel(row.runStatus)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {totalPages > 1 && (
            <nav
              aria-label="Görev listesi sayfalama"
              className="mt-3 flex items-center gap-3 text-sm"
            >
              {tasks.page > 1 && (
                <Link
                  href={`/admin/candidate-batches/${batchId}/adaylar?taskPage=${tasks.page - 1}`}
                  className="min-h-[44px] rounded-md border border-neutral-700 px-3 py-2"
                >
                  Önceki
                </Link>
              )}
              <span className="text-neutral-400">
                Sayfa {tasks.page} / {totalPages} ({tasks.total} görev)
              </span>
              {tasks.page < totalPages && (
                <Link
                  href={`/admin/candidate-batches/${batchId}/adaylar?taskPage=${tasks.page + 1}`}
                  className="min-h-[44px] rounded-md border border-neutral-700 px-3 py-2"
                >
                  Sonraki
                </Link>
              )}
            </nav>
          )}
        </>
      ) : (
        <p className="mt-2 text-sm text-neutral-400" role="status">
          Kayıtlı görev yok. Yukarıdan atama yapabilirsiniz.
        </p>
      )}
    </section>
  )
}
