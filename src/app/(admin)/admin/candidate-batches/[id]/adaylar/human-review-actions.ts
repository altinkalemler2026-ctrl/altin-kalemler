"use server"

/**
 * AK-BULK-REVIEW-01 — İnsan inceleme görevi toplu atama sunucu aksiyonu.
 *
 * TASARIM SÖZLEŞMESİ (AK-BULK-HUMAN-01 §2.6 eksik bağlantısı):
 *  1. DEĞERLENDİRME ÜRETMEZ: Bu modül yalnız GÖREV ATAR. Süre/özgünlük
 *     sonuçları hâlâ gerçek kişilerce GatePanel'in mevcut submit
 *     formlarından girilir (035/036 submit_* RPC'lerine dokunulmaz).
 *  2. TEK YAZMA YÜZEYİ: migration 168 (taslak)
 *     `assign_human_review_tasks` RPC'si. Yetki, bağımsızlık, idempotens
 *     ve eşzamanlılık kuralları RPC içinde fail-closed'dur; bu katman
 *     onları GEVŞETMEZ, yalnız Türkçe sonuç üretir.
 *  3. KAPSAM SUNUCUDA YENİDEN TÜRETİLİR: istemcinin görev anahtarları
 *     güvenilmez; adaylar `get_bulk_gate_control_status` anlık
 *     görüntüsünde yoksa işlenmez.
 *  4. ÖLÇEK: tek istekte en fazla MAX_HUMAN_REVIEW_ASSIGN_ITEMS (100)
 *     görev — 100'dan büyük paketler kontrollü alt partilerle yürür.
 *  5. DENETİM: atama izi RPC içinde admin_audit_log'a yazılır; bu
 *     katman ek log uydurmaz.
 *  6. NEXT 16 KISITI: "use server" modülünde dışa yalnız async fonksiyon.
 */

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { hasCandidateBatchReadPermission } from "@/lib/admin/candidate-batches"
import { mapBulkStatusSnapshot } from "@/lib/admin/bulk-gate-control"
import { parseBatchUuid } from "@/lib/admin/candidate-batches-errors"
import {
  HUMAN_REVIEW_ACTION_MESSAGES,
  humanReviewLabel,
  parseHumanReviewAssignForm,
  type HumanReviewAssignmentItem,
} from "@/lib/admin/human-review-tasks"

type GenericRpc = (
  functionName: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message: string } | null }>

/** Atama yetki ikilisi — 168 assign RPC'sinin kontrolüyle birebir. */
const ASSIGN_PERMISSIONS = ["ai.manage", "questions.approve"] as const

export interface HumanReviewAssignResultItem {
  stagingQuestionId: string
  gateKey: string
  reviewerNumber: number | null
  status: string
  message: string
}

export interface HumanReviewAssignResult {
  ok: boolean
  assignedCount: number
  reassignedCount: number
  alreadyAssignedCount: number
  rejectedCount: number
  results: HumanReviewAssignResultItem[]
  message: string
}

const ASSIGN_FAILED_STATUS = "assignment_failed"

function emptyResult(message: string): HumanReviewAssignResult {
  return {
    ok: false,
    assignedCount: 0,
    reassignedCount: 0,
    alreadyAssignedCount: 0,
    rejectedCount: 0,
    results: [],
    message,
  }
}

function readField(formData: FormData, key: string): string {
  const value = formData.get(key)
  return typeof value === "string" ? value : ""
}

function readList(formData: FormData, key: string): string[] {
  const value = formData.getAll(key)
  return value.filter((entry): entry is string => typeof entry === "string")
}

async function hasPermission(code: string): Promise<boolean> {
  const supabase = await createClient()
  const rpc = supabase.rpc.bind(supabase) as unknown as GenericRpc
  const { data, error } = await rpc("teacher_review_admin_has_permission", {
    p_permission_code: code,
  })
  return !error && data === true
}

function mapAssignOutcomes(data: unknown): {
  items: HumanReviewAssignResultItem[]
  assigned: number
  reassigned: number
  already: number
  rejected: number
} {
  const record =
    data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : {}
  const rawResults = Array.isArray(record.results) ? record.results : []
  const items: HumanReviewAssignResultItem[] = []
  for (const entry of rawResults) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue
    const row = entry as Record<string, unknown>
    const status =
      typeof row.status === "string" && row.status.length > 0
        ? row.status
        : ASSIGN_FAILED_STATUS
    const reason =
      typeof row.reason_code === "string" && row.reason_code.length > 0
        ? row.reason_code
        : null
    items.push({
      stagingQuestionId:
        typeof row.staging_question_id === "string"
          ? row.staging_question_id
          : "",
      gateKey: typeof row.gate_key === "string" ? row.gate_key : "",
      reviewerNumber:
        typeof row.reviewer_number === "number" ? row.reviewer_number : null,
      status,
      message:
        status === "rejected" || status === ASSIGN_FAILED_STATUS
          ? humanReviewLabel(reason)
          : humanReviewLabel(status),
    })
  }
  const read = (key: string) => {
    const value = record[key]
    return typeof value === "number" && Number.isFinite(value) ? value : 0
  }
  return {
    items,
    assigned: read("assigned"),
    reassigned: read("reassigned"),
    already: read("already_assigned"),
    rejected: read("rejected"),
  }
}

/**
 * Seçili insan inceleme görevlerini bir inceleyiciye toplu atar.
 *
 * Girdi: `batchId` + yinelenen `taskKeys` ("<uuid>|<gate>|<slot>") +
 * `assigneeId` (veya slot bazlı `assigneeId1`/`assigneeId2`).
 * Kısmi başarı aday bazında döner; `ok` yalnız hiç reddedilmeyince true.
 */
export async function assignHumanReviewTasksAction(
  formData: FormData
): Promise<HumanReviewAssignResult> {
  const batchId = parseBatchUuid(readField(formData, "batchId").trim())
  if (!batchId) return emptyResult(HUMAN_REVIEW_ACTION_MESSAGES.generic)

  const parsed = parseHumanReviewAssignForm({
    taskKeys: readList(formData, "taskKeys"),
    assigneeId: readField(formData, "assigneeId"),
    assigneeBySlot: {
      1: readField(formData, "assigneeId1") || undefined,
      2: readField(formData, "assigneeId2") || undefined,
    } as Partial<Record<1 | 2, string>>,
  })
  if (parsed.tooMany) return emptyResult(HUMAN_REVIEW_ACTION_MESSAGES.tooMany)
  if (parsed.items.length === 0) {
    return emptyResult(
      parsed.errors[0] ?? HUMAN_REVIEW_ACTION_MESSAGES.noSelection
    )
  }

  // 1) Oturum
  const supabase = await createClient()
  const { data: userData } = await supabase.auth.getUser()
  if (!userData.user) {
    return emptyResult(HUMAN_REVIEW_ACTION_MESSAGES.authRequired)
  }
  // 2) Okuma + atama yetki ikilisi (sunucuda yeniden doğrulanır)
  if (!(await hasCandidateBatchReadPermission())) {
    return emptyResult(HUMAN_REVIEW_ACTION_MESSAGES.readForbidden)
  }
  let permissionOk = false
  for (const code of ASSIGN_PERMISSIONS) {
    if (await hasPermission(code)) {
      permissionOk = true
      break
    }
  }
  if (!permissionOk) {
    return emptyResult(HUMAN_REVIEW_ACTION_MESSAGES.forbidden)
  }

  // 3) Kapsam sunucudan yeniden türetilir: pakette görünmeyen adayların
  //    görevleri RPC'ye HİÇ gönderilmez.
  const rpc = supabase.rpc.bind(supabase) as unknown as GenericRpc
  const { data: statusData, error: statusError } = await rpc(
    "get_bulk_gate_control_status",
    { p_batch_id: batchId }
  )
  if (statusError) return emptyResult(HUMAN_REVIEW_ACTION_MESSAGES.generic)
  const snapshot = mapBulkStatusSnapshot(statusData)
  const inScope = new Set(
    snapshot.candidates.map((row) => row.stagingQuestionId)
  )

  const scoped: HumanReviewAssignmentItem[] = []
  let rejectedCount = 0
  const results: HumanReviewAssignResultItem[] = []
  for (const item of parsed.items) {
    if (!inScope.has(item.stagingQuestionId)) {
      rejectedCount += 1
      results.push({
        stagingQuestionId: item.stagingQuestionId,
        gateKey: item.gateKey,
        reviewerNumber: item.reviewerNumber,
        status: ASSIGN_FAILED_STATUS,
        message: "Aday bu pakette (görünür kapsamda) bulunamadı.",
      })
      continue
    }
    scoped.push(item)
  }
  if (scoped.length === 0) {
    return {
      ok: false,
      assignedCount: 0,
      reassignedCount: 0,
      alreadyAssignedCount: 0,
      rejectedCount,
      results,
      message:
        "Hiçbir görev kapsam içinde atanabilir bulunmadı: aday bazındaki gerekçeleri inceleyin.",
    }
  }

  // 4) TEK yazma çağrısı — kuralların tamamı 168 RPC'sinde fail-closed.
  const { data, error } = await rpc("assign_human_review_tasks", {
    p_batch_id: batchId,
    p_items: scoped.map((item) => ({
      staging_question_id: item.stagingQuestionId,
      gate_key: item.gateKey,
      reviewer_number: item.reviewerNumber,
      assignee_id: item.assigneeId,
    })),
  })
  if (error) {
    return {
      ...emptyResult(
        "Atama sunucu tarafından reddedildi. Görevleri kontrol edip tekrar deneyin."
      ),
      rejectedCount: scoped.length + rejectedCount,
    }
  }

  const mapped = mapAssignOutcomes(data)
  const allResults = [...results, ...mapped.items]
  const totalRejected = mapped.rejected + rejectedCount
  const ok =
    totalRejected === 0 &&
    mapped.assigned + mapped.reassigned + mapped.already > 0

  // 5) Yalnız admin rotaları — öğrenci yüzeyine dokunulmaz.
  revalidatePath(`/admin/candidate-batches/${batchId}/adaylar`)
  revalidatePath(`/admin/candidate-batches/${batchId}`)

  return {
    ok,
    assignedCount: mapped.assigned,
    reassignedCount: mapped.reassigned,
    alreadyAssignedCount: mapped.already,
    rejectedCount: totalRejected,
    results: allResults,
    message: ok
      ? HUMAN_REVIEW_ACTION_MESSAGES.done(
          mapped.assigned + mapped.reassigned,
          mapped.already
        )
      : "Atama kısmi sonuçlandı: aday bazındaki gerekçeleri inceleyin.",
  }
}
