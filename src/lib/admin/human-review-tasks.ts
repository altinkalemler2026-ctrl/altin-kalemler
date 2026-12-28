/**
 * AK-BULK-REVIEW-01 — Paket bazlı insan inceleme görev yönetimi DTO katmanı.
 *
 * - Migration 168 (TASLAK) RPC'lerini sarar:
 *   • public.assign_human_review_tasks(uuid, jsonb)  → toplu atama
 *   • public.list_human_review_tasks(...)            → görev listesi
 *   • public.human_review_package_summary(uuid)      → yönetici özeti
 *   • public.human_review_reviewer_candidates()      → inceleme havuzu
 * - Yetki RPC tarafında fail-closed doğrulanır; bu modül yetkiyi
 *   GENİŞLETMEZ, yalnız DTO allowlist'i ve Türkçe etiketleri tutar.
 * - Değerlendirme ÜRETMEZ: bu katmanın hiçbir gerçek/inşa edilmiş insan
 *   sonucu üretmediği test kanıtıyla sabittir (yalnız atama/takip).
 * - Slot türetimi 035/036 makine durumlarından yapılır (tek doğruluk
 *   kaynağı run durumu): waiting_reviewer_1 → slot {1,2},
 *   waiting_reviewer_2 → {2}, diğer durumlar → {} (görev yok).
 */

import type { BulkCandidateRow } from "@/lib/admin/bulk-gate-control"

/** İnsan kapısı anahtarları — BULK_HUMAN_GATE_KEYS ile birebir aynı küme. */
export const HUMAN_REVIEW_GATES = ["solve_time", "originality"] as const
export type HumanReviewGateKey = (typeof HUMAN_REVIEW_GATES)[number]

export const HUMAN_REVIEW_GATE_LABELS: Record<HumanReviewGateKey, string> = {
  solve_time: "Çözüm Süresi",
  originality: "Özgünlük ve Telif",
}

/** Tek toplu atama isteğindeki azami görev sayısı (167/100 kalıbı). */
export const MAX_HUMAN_REVIEW_ASSIGN_ITEMS = 100

/** Görev listesi sayfa üst sınırı (SQL tarafındaki clamp ile aynı). */
export const HUMAN_REVIEW_LIST_MAX_LIMIT = 500

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// ---------------------------------------------------------------------------
// Slot türetimi (yalın, 035/036 makinesinin salt-okunur yansıması)
// ---------------------------------------------------------------------------

/** Run durumundan o kapı için AÇIK inceleme slotları. */
export function openHumanReviewSlots(
  runStatus: string | null
): Array<1 | 2> {
  if (runStatus === "waiting_reviewer_1") return [1, 2]
  if (runStatus === "waiting_reviewer_2") return [2]
  return []
}

export interface HumanReviewGateDemand {
  gate: HumanReviewGateKey
  status: string | null
  /** Bekleyen slotlar (atama hedefi). */
  openSlots: Array<1 | 2>
  /** Doğrulanmış slotlar (tamamlanan görev sayacı). */
  done: boolean
  /** Uyuşmazlık/bloke gibi terminal olmayan insan dışı durumlar. */
  blocked: boolean
}

/** Aday satırından iki insan kapısının ihtiyacını türetir. */
export function humanReviewDemandOf(
  row: BulkCandidateRow
): HumanReviewGateDemand[] {
  return HUMAN_REVIEW_GATES.map((gate) => {
    const status = row.gates[gate]?.status ?? null
    const openSlots = openHumanReviewSlots(status)
    return {
      gate,
      status,
      openSlots,
      done: status === "verified",
      blocked:
        status !== null &&
        openSlots.length === 0 &&
        status !== "verified" &&
        status !== "completed",
    }
  })
}

// ---------------------------------------------------------------------------
// Atama girdisi ayrıştırma (allowlist; ham form asla geçmez)
// ---------------------------------------------------------------------------

export interface HumanReviewAssignmentItem {
  stagingQuestionId: string
  gateKey: HumanReviewGateKey
  reviewerNumber: 1 | 2
  assigneeId: string
}

/** Bileşik görev anahtarı: "<uuid>|<gate>|<slot>". */
export function parseHumanReviewTaskKey(
  raw: string
): { stagingQuestionId: string; gateKey: HumanReviewGateKey; reviewerNumber: 1 | 2 } | null {
  const parts = raw.trim().split("|")
  if (parts.length !== 3) return null
  const [uuid, gate, slot] = parts
  if (!UUID_PATTERN.test(uuid)) return null
  if (!HUMAN_REVIEW_GATES.includes(gate as HumanReviewGateKey)) return null
  if (slot !== "1" && slot !== "2") return null
  return {
    stagingQuestionId: uuid.toLowerCase(),
    gateKey: gate as HumanReviewGateKey,
    reviewerNumber: slot === "1" ? 1 : 2,
  }
}

export interface HumanReviewAssignParse {
  items: HumanReviewAssignmentItem[]
  /** Ayrıştırma/red nedenleri (Türkçe; ham veri sızmaz). */
  errors: string[]
  tooMany: boolean
}

/**
 * Form alanlarını RPC girdisine çevirir. Geçersiz satır atlanır, tekrarlı
 * (görev, kişi) tek item olur; aynı görev için ÇELİŞEN iki kişi hata sayılır.
 */
export function parseHumanReviewAssignForm(input: {
  taskKeys: string[]
  assigneeId: string
  /** Slot bazlı kişi seçenekleri (ikisi birden verilebilir). */
  assigneeBySlot?: Partial<Record<1 | 2, string>>
}): HumanReviewAssignParse {
  const errors: string[] = []
  const byTask = new Map<string, HumanReviewAssignmentItem>()
  let tooMany = false

  const assigneeSingle = input.assigneeId.trim().toLowerCase()
  if (assigneeSingle && !UUID_PATTERN.test(assigneeSingle)) {
    errors.push("İnceleyici seçimi geçersiz.")
  }

  for (const raw of input.taskKeys) {
    const task = parseHumanReviewTaskKey(raw)
    if (task === null) continue
    const taskKey = `${task.stagingQuestionId}|${task.gateKey}|${task.reviewerNumber}`

    const slotAssignee = input.assigneeBySlot?.[task.reviewerNumber]
    const assignee = (slotAssignee ?? assigneeSingle).trim().toLowerCase()
    if (!UUID_PATTERN.test(assignee)) {
      errors.push("İnceleyici seçimi geçersiz.")
      continue
    }
    const existing = byTask.get(taskKey)
    if (existing) {
      // İdempotent tekrar: aynı görev + aynı kişi sessizce tek kalır.
      // Çelişen kişi (gelecekteki girdi biçimlerine karşı savunma) red.
      if (existing.assigneeId !== assignee) {
        errors.push("Aynı görev için iki farklı inceleyici seçilemez.")
      }
      continue
    }
    byTask.set(taskKey, {
      stagingQuestionId: task.stagingQuestionId,
      gateKey: task.gateKey,
      reviewerNumber: task.reviewerNumber,
      assigneeId: assignee,
    })
  }

  const items = [...byTask.values()]
  if (items.length > MAX_HUMAN_REVIEW_ASSIGN_ITEMS) {
    tooMany = true
  }
  return { items: tooMany ? [] : items, errors, tooMany }
}

// ---------------------------------------------------------------------------
// RPC çıktı → DTO allowlist okuyucuları
// ---------------------------------------------------------------------------

export interface HumanReviewTaskRow {
  assignmentId: string
  stagingQuestionId: string
  clientQuestionId: string | null
  candidatePosition: number | null
  gateKey: HumanReviewGateKey
  reviewerNumber: 1 | 2
  assigneeId: string
  assigneeName: string
  status: "assigned" | "completed" | "cancelled"
  runStatus: string | null
}

export interface HumanReviewTaskList {
  total: number
  page: number
  limit: number
  scope: string
  restrictedToSelf: boolean
  items: HumanReviewTaskRow[]
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null
}

function readNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function readBoolean(value: unknown): boolean {
  return value === true
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function mapTaskRow(value: unknown): HumanReviewTaskRow | null {
  if (!isRecord(value)) return null
  const assignmentId = readString(value.assignment_id)
  const stagingQuestionId = readString(value.staging_question_id)
  const gateKey = readString(value.gate_key)
  const reviewerNumber = readNumber(value.reviewer_number)
  const assigneeId = readString(value.assignee_id)
  const status = readString(value.status)
  if (
    assignmentId === null ||
    stagingQuestionId === null ||
    gateKey === null ||
    !HUMAN_REVIEW_GATES.includes(gateKey as HumanReviewGateKey) ||
    (reviewerNumber !== 1 && reviewerNumber !== 2) ||
    assigneeId === null ||
    (status !== "assigned" && status !== "completed" && status !== "cancelled")
  ) {
    return null
  }
  return {
    assignmentId,
    stagingQuestionId,
    clientQuestionId: readString(value.client_question_id),
    candidatePosition: readNumber(value.candidate_position),
    gateKey: gateKey as HumanReviewGateKey,
    reviewerNumber,
    assigneeId,
    assigneeName: readString(value.assignee_name) ?? assigneeId,
    status,
    runStatus: readString(value.run_status),
  }
}

export function mapHumanReviewTaskList(value: unknown): HumanReviewTaskList {
  const record = isRecord(value) ? value : {}
  const items: HumanReviewTaskRow[] = []
  const rawItems = Array.isArray(record.items) ? record.items : []
  for (const entry of rawItems) {
    const mapped = mapTaskRow(entry)
    if (mapped !== null) items.push(mapped)
  }
  return {
    total: readNumber(record.total) ?? items.length,
    page: Math.max(1, readNumber(record.page) ?? 1),
    limit: Math.min(
      HUMAN_REVIEW_LIST_MAX_LIMIT,
      Math.max(1, readNumber(record.limit) ?? 100)
    ),
    scope: readString(record.scope) ?? "open",
    restrictedToSelf: readBoolean(record.restricted_to_self),
    items,
  }
}

export interface HumanReviewGateCounters {
  open: number
  second: number
  verified: number
  blocked: number
}

const ZERO_COUNTERS: HumanReviewGateCounters = {
  open: 0,
  second: 0,
  verified: 0,
  blocked: 0,
}

export interface HumanReviewSummary {
  batchId: string
  candidatesOpenTotal: number
  automationStarted: number
  readyForApproval: number
  solveTime: HumanReviewGateCounters
  originality: HumanReviewGateCounters
  assignments: { assigned: number; completed: number }
}

function readCounters(value: unknown): HumanReviewGateCounters {
  if (!isRecord(value)) return { ...ZERO_COUNTERS }
  return {
    open: readNumber(value.open) ?? 0,
    second: readNumber(value.second) ?? 0,
    verified: readNumber(value.verified) ?? 0,
    blocked: readNumber(value.blocked) ?? 0,
  }
}

export function mapHumanReviewSummary(value: unknown): HumanReviewSummary {
  const record = isRecord(value) ? value : {}
  const assignments = isRecord(record.assignments) ? record.assignments : {}
  return {
    batchId: readString(record.batch_id) ?? "",
    candidatesOpenTotal: readNumber(record.candidates_open_total) ?? 0,
    automationStarted: readNumber(record.automation_started) ?? 0,
    readyForApproval: readNumber(record.ready_for_approval) ?? 0,
    solveTime: readCounters(record.solve_time),
    originality: readCounters(record.originality),
    assignments: {
      assigned: readNumber(assignments.assigned) ?? 0,
      completed: readNumber(assignments.completed) ?? 0,
    },
  }
}

export interface ReviewerCandidate {
  assigneeId: string
  assigneeName: string
}

export function mapReviewerCandidates(value: unknown): ReviewerCandidate[] {
  if (!Array.isArray(value)) return []
  const out: ReviewerCandidate[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const assigneeId = readString(entry.assignee_id)
    if (assigneeId === null || !UUID_PATTERN.test(assigneeId)) continue
    out.push({
      assigneeId,
      assigneeName: readString(entry.assignee_name) ?? assigneeId,
    })
  }
  return out
}

// ---------------------------------------------------------------------------
// Sonuç/etiket metinleri (Türkçe; ham DB hatası sızmaz)
// ---------------------------------------------------------------------------

export const HUMAN_REVIEW_RESULT_LABELS: Record<string, string> = {
  assigned: "Atandı",
  reassigned: "Yeni inceleyiciye devredildi",
  already_assigned: "Zaten bu inceleyiciye atanmıştı (tekrar yazılmadı)",
  completed: "Görev tamamlanmış",
  rejected: "Reddedildi",
}

export const HUMAN_REVIEW_REASON_LABELS: Record<string, string> = {
  invalid_item: "Görev kaydı geçersiz.",
  not_in_batch_or_terminal: "Aday bu pakette değil ya da kararı kapanmış.",
  run_not_started: "Kapı çalışma kaydı açılmamış; önce kapı başlatılmalı.",
  run_not_in_human_queue: "Kapı insan sırasında değil (tamamlanmış/bloke).",
  assignee_not_reviewer: "Seçilen kişinin inceleme yetkisi (ai.manage) yok.",
  independence_conflict:
    "Aynı kişi bu sorunun diğer inceleme slotuna atanmış — bağımsızlık kuralı.",
  already_reviewed: "Bu slot için inceleme zaten gönderilmiş.",
  assignment_failed: "Atama sunucu tarafından reddedildi.",
  reviewer_independence_violation:
    "Aynı inceleyici bir sorunun iki bağımsız slotunu dolduramaz.",
  review_assignment_mismatch:
    "Bu görev size atanmamış; görevli gönderimi reddedildi.",
}

export function humanReviewLabel(code: string | null): string {
  if (code === null) return "bilinmiyor"
  return HUMAN_REVIEW_RESULT_LABELS[code] ?? HUMAN_REVIEW_REASON_LABELS[code] ?? code
}

export const HUMAN_REVIEW_ACTION_MESSAGES = {
  authRequired: "Bu işlemi yapmak için giriş yapmalısınız.",
  forbidden:
    "Görev atama için yetkiniz yok. Bu işlem yalnız 'ai.manage' veya 'questions.approve' izinli hesapla yapılabilir.",
  readForbidden: "Bu panel için gerekli yetkiniz yok.",
  noSelection: "Hiçbir inceleme görevi seçilmedi.",
  tooMany: `Tek seferde en fazla ${MAX_HUMAN_REVIEW_ASSIGN_ITEMS} görev atanabilir. Lütfen seçimi daraltın.`,
  generic: "İşlem şu anda tamamlanamadı. Lütfen tekrar deneyin.",
  done: (assigned: number, already: number) =>
    `Atama tamamlandı: ${assigned} yeni atama, ${already} zaten atanmıştı.`,
} as const
