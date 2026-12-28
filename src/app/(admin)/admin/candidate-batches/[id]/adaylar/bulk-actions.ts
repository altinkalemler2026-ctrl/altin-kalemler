"use server"

/**
 * WP-10 — Toplu kapı kontrolü sunucu aksiyonları.
 *
 * Güvenlik sözleşmesi (tek adaylı `actions.ts` ve `gate-actions.ts` ile aynı):
 *  1. Oturum yoksa `/login`'e yönlendirilir; RPC HİÇ çağrılmaz.
 *  2. Her aksiyon yetkisini sunucuda yeniden doğrular
 *     (ai.manage VEYA questions.approve).
 *  3. Girdiler saf ayrıştırıcılarla doğrulanır (beyaz liste + UUID).
 *  4. Plan sunucuda yeniden hesaplanır; istemcinin gönderdiği kapsam
 *     güvenilmez. Önizleme ile başlatma arasında kapsam değişirse
 *     başlatma reddedilir (fail-closed).
 *  5. Tek yazma noktası ilgili `public.*` RPC'sidir. `verified` değerini
 *     yalnız RPC konsensus motoru üretir; bu dosya sonuç üretmez.
 *  6. Toplu nihai onay, mevcut karar akışını (`review_and_promote_ai_question`)
 *     kullanır. Öğrenciye yayın/aktivasyon/kasa üyeliği YOKTUR.
 *  7. Hata mesajları tanımlı Türkçe metne çevrilir; ham DB mesajı sızmaz.
 */

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { hasCandidateBatchReadPermission } from "@/lib/admin/candidate-batches"
import {
  BULK_MODEL_OPTIONS,
  bulkRowBlockerReason,
  isBulkApprovalEligible,
  mapBulkPlan,
  mapBulkStatusSnapshot,
  parseBulkCandidateIds,
  parseBulkGateSelection,
  type BulkPlan,
  type BulkGateKey,
} from "@/lib/admin/bulk-gate-control"
import { parseBatchUuid } from "@/lib/admin/candidate-batches-errors"

type GenericRpc = (
  functionName: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message: string } | null }>

/**
 * Aksiyon mesajları — MODÜL İÇİ kullanım içindir.
 *
 * NOT: `"use server"` dosyalarında fonksiyon olmayan runtime değerleri
 * dışa aktarılamaz (Next 16.3.8 SWC çıktısı `ensureServerEntryExports`
 * çağırır ve `typeof !== "function"` olduğunda E352 hatası fırlatır;
 * ayrıca değer `registerServerReference` ile server action olarak kaydedilir).
 * Tüketeciler yalnız bu modülün async fonksiyonlarını import eder.
 */
const BULK_ACTION_MESSAGES = {
  authRequired: "Bu işlemi yapmak için giriş yapmalısınız.",
  forbidden:
    "Toplu kapı kontrolü için yetkiniz yok. Lütfen sistem yöneticinizle iletişime geçin.",
  batchNotFound: "Aday yükleme paketi bulunamadı.",
  noSelection: "Hiçbir aday seçilmedi.",
  noGates: "En az bir kapı türü seçmelisiniz.",
  invalidModel:
    "Seçilen model bu ekran için tanımlı değil. Yalnız listedeki ücretli model kullanılabilir.",
  scopeChanged:
    "Kapsam önizlemeden sonra değişti. Lütfen önizlemeyi yenileyip tekrar onaylayın.",
  generic: "İşlem şu anda tamamlanamadı. Lütfen tekrar deneyin.",
  started: "Toplu kontrol başlatıldı.",
  stopped: "Toplu kontrol durduruldu. Yeni iş alınmayacak.",
  resumed: "Toplu kontrol devam ediyor.",
  retried: "Başarısız görevler yeniden kuyruğa alındı.",
  approvalPartial:
    "Toplu onay tamamlanmadı: bazı adaylar onaylanamadı. Sonuçlar aşağıda listelenmiştir.",
  approvalDone: "Seçilen adaylar onaylandı.",
} as const

/** Aksiyonlarda kullanılan kapsam girdileri. */
interface BulkScopeInput {
  batchId: string
  scope: "selection" | "filter"
  groupFilter: string | null
  gates: BulkGateKey[]
  candidateIds: string[]
  model: string
}

function listPath(batchId: string): string {
  return `/admin/candidate-batches/${batchId}/adaylar`
}

function flash(path: string, kind: "ok" | "error", message: string): never {
  const params = new URLSearchParams()
  params.set(kind, message)
  redirect(`${path}${path.includes("?") ? "&" : "?"}${params.toString()}`)
}

function readField(formData: FormData, key: string): string {
  const value = formData.get(key)
  return typeof value === "string" ? value : ""
}

function readList(formData: FormData, key: string): string[] {
  const value = formData.getAll(key)
  return value.filter((entry): entry is string => typeof entry === "string")
}

/**
 * Sunucu tarafı model beyaz listesi.
 *
 * Ürün kuralı: aday gövdesi yalnız tanımlı ücretli modele gönderilir.
 * İstemci `select` seçenekleri güvenilmez; elle hazırlanmış bir istek
 * listede olmayan model gönderirse reddedilir (fail-closed).
 */
const ALLOWED_BULK_MODELS: ReadonlySet<string> = new Set(
  BULK_MODEL_OPTIONS.map((option) => option.id)
)

function parseBulkModel(value: string): string | null {
  const model = value.trim()
  return ALLOWED_BULK_MODELS.has(model) ? model : null
}

/**
 * Form girdisini güvenli kapsam nesnesine çevirir (geçersizse null).
 *
 * `"use server"` dosyasında dışa açılan her fonksiyon async olmak
 * zorundadır; bu yardımcı yalnız aksiyonların içinde kullanılır.
 */
async function parseBulkScopeInput(formData: FormData): Promise<BulkScopeInput | null> {
  const batchId = parseBatchUuid(readField(formData, "batchId").trim())
  if (!batchId) return null

  const rawScope = readField(formData, "scope").trim()
  const scope: "selection" | "filter" =
    rawScope === "filter" ? "filter" : "selection"

  const gates = parseBulkGateSelection(readList(formData, "gates"))
  if (gates.length === 0) return null

  const rawGroup = readField(formData, "groupFilter").trim()
  const groupFilter = rawGroup.length > 0 ? rawGroup : null
  const candidateIds = parseBulkCandidateIds(readList(formData, "candidateIds"))

  return {
    batchId,
    scope,
    groupFilter,
    gates,
    candidateIds,
    // Beyaz listede olmayan model boş dizeye çevrilir; aksiyonlar fail-closed
    // davranır (önizleme/başlatma reddedilir).
    model: parseBulkModel(readField(formData, "model")) ?? "",
  }
}

// ---------------------------------------------------------------------------
// 1) PLAN ÖNİZLEME (salt-okunur)
// ---------------------------------------------------------------------------

export type BulkPlanPreviewResult =
  | { ok: true; plan: BulkPlan }
  | { ok: false; message: string }

/**
 * Kapsam önizlemesi: aday sayısı, kapı türleri, planlanan ilk adım görevi
 * ve maliyet durumu. Bu adım HİÇBİR şey başlatmaz.
 */
export async function previewBulkGatePlanAction(
  formData: FormData
): Promise<BulkPlanPreviewResult> {
  const input = await parseBulkScopeInput(formData)
  if (input === null) {
    return { ok: false, message: BULK_ACTION_MESSAGES.generic }
  }

  const supabase = await createClient()
  const { data: userData } = await supabase.auth.getUser()
  if (!userData.user) {
    return { ok: false, message: BULK_ACTION_MESSAGES.authRequired }
  }
  if (!(await hasCandidateBatchReadPermission())) {
    return { ok: false, message: BULK_ACTION_MESSAGES.forbidden }
  }
  if (input.gates.length === 0) {
    return { ok: false, message: BULK_ACTION_MESSAGES.noGates }
  }
  if (input.scope === "selection" && input.candidateIds.length === 0) {
    return { ok: false, message: BULK_ACTION_MESSAGES.noSelection }
  }
  if (input.model.length === 0) {
    return { ok: false, message: BULK_ACTION_MESSAGES.invalidModel }
  }

  const rpc = supabase.rpc.bind(supabase) as unknown as GenericRpc
  const { data, error } = await rpc("plan_bulk_gate_control", {
    p_batch_id: input.batchId,
    p_scope: input.scope,
    p_candidate_ids: input.candidateIds,
    p_gates: input.gates,
    p_group_filter: input.groupFilter,
  })

  if (error) {
    return { ok: false, message: BULK_ACTION_MESSAGES.generic }
  }

  return { ok: true, plan: mapBulkPlan(data) }
}

// ---------------------------------------------------------------------------
// 2) TOPLU BAŞLAT (iki adım: önizleme + açık onay)
// ---------------------------------------------------------------------------

export async function startBulkGateControlAction(
  formData: FormData
): Promise<void> {
  const input = await parseBulkScopeInput(formData)
  if (input === null) {
    flash("/admin/candidate-batches", "error", BULK_ACTION_MESSAGES.generic)
  }

  const path = listPath(input.batchId)

  const supabase = await createClient()
  const { data: userData } = await supabase.auth.getUser()
  if (!userData.user) {
    redirect("/login")
  }
  if (!(await hasCandidateBatchReadPermission())) {
    flash(path, "error", BULK_ACTION_MESSAGES.forbidden)
  }
  if (input.gates.length === 0) {
    flash(path, "error", BULK_ACTION_MESSAGES.noGates)
  }
  if (input.scope === "selection" && input.candidateIds.length === 0) {
    flash(path, "error", BULK_ACTION_MESSAGES.noSelection)
  }
  if (input.model.length === 0) {
    flash(path, "error", BULK_ACTION_MESSAGES.invalidModel)
  }

  const rpc = supabase.rpc.bind(supabase) as unknown as GenericRpc

  // Kapsam sunucuda yeniden hesaplanır; önizleme ile farklıysa reddedilir.
  const { data: planData, error: planError } = await rpc(
    "plan_bulk_gate_control",
    {
      p_batch_id: input.batchId,
      p_scope: input.scope,
      p_candidate_ids: input.candidateIds,
      p_gates: input.gates,
      p_group_filter: input.groupFilter,
    }
  )
  if (planError) {
    flash(path, "error", BULK_ACTION_MESSAGES.generic)
  }

  const plan = mapBulkPlan(planData)
  const confirmedCalls = Number(readField(formData, "confirmCalls").trim())
  if (!Number.isFinite(confirmedCalls) || confirmedCalls !== plan.plannedModelCalls) {
    flash(path, "error", BULK_ACTION_MESSAGES.scopeChanged)
  }

  const { data: startData, error: startError } = await rpc(
    "start_bulk_gate_control",
    {
      p_batch_id: input.batchId,
      p_scope: input.scope,
      p_candidate_ids: input.candidateIds,
      p_gates: input.gates,
      p_group_filter: input.groupFilter,
      p_model: input.model,
    }
  )
  if (startError) {
    flash(path, "error", BULK_ACTION_MESSAGES.generic)
  }

  const result = mapBulkPlan(startData)
  revalidatePath(path)
  revalidatePath(`/admin/candidate-batches/${input.batchId}`)

  flash(
    path,
    "ok",
    `${BULK_ACTION_MESSAGES.started} ${result.plannedModelCalls} model çağrısı planlandı (${result.selectedCandidateCount} aday).`
  )
}

// ---------------------------------------------------------------------------
// 3) DURDUR / DEVAM ET
// ---------------------------------------------------------------------------

export async function setBulkGateStopAction(formData: FormData): Promise<void> {
  const batchId = parseBatchUuid(readField(formData, "batchId").trim())
  const bulkRunId = parseBatchUuid(readField(formData, "bulkRunId").trim())
  const stop = readField(formData, "stop").trim() === "1"
  if (!batchId) {
    flash("/admin/candidate-batches", "error", BULK_ACTION_MESSAGES.generic)
  }
  if (!bulkRunId) {
    flash(listPath(batchId), "error", BULK_ACTION_MESSAGES.generic)
  }

  const path = listPath(batchId)
  const supabase = await createClient()
  const { data: userData } = await supabase.auth.getUser()
  if (!userData.user) {
    redirect("/login")
  }
  if (!(await hasCandidateBatchReadPermission())) {
    flash(path, "error", BULK_ACTION_MESSAGES.forbidden)
  }

  const rpc = supabase.rpc.bind(supabase) as unknown as GenericRpc
  const { error } = await rpc("set_bulk_gate_control_stop", {
    p_bulk_run_id: bulkRunId,
    p_stop: stop,
  })
  if (error) {
    flash(path, "error", BULK_ACTION_MESSAGES.generic)
  }

  revalidatePath(path)
  flash(path, "ok", stop ? BULK_ACTION_MESSAGES.stopped : BULK_ACTION_MESSAGES.resumed)
}

// ---------------------------------------------------------------------------
// 4) BAŞARISIZ TEKNİK İŞLERİ KONTROLLÜ YENİDEN DENE
// ---------------------------------------------------------------------------

export async function retryFailedBulkGateTasksAction(
  formData: FormData
): Promise<void> {
  const batchId = parseBatchUuid(readField(formData, "batchId").trim())
  const bulkRunId = parseBatchUuid(readField(formData, "bulkRunId").trim())
  if (!batchId) {
    flash("/admin/candidate-batches", "error", BULK_ACTION_MESSAGES.generic)
  }
  if (!bulkRunId) {
    flash(listPath(batchId), "error", BULK_ACTION_MESSAGES.generic)
  }

  const path = listPath(batchId)
  const supabase = await createClient()
  const { data: userData } = await supabase.auth.getUser()
  if (!userData.user) {
    redirect("/login")
  }
  if (!(await hasCandidateBatchReadPermission())) {
    flash(path, "error", BULK_ACTION_MESSAGES.forbidden)
  }

  const rpc = supabase.rpc.bind(supabase) as unknown as GenericRpc
  const { error } = await rpc("retry_failed_bulk_gate_tasks", {
    p_bulk_run_id: bulkRunId,
  })
  if (error) {
    flash(path, "error", BULK_ACTION_MESSAGES.generic)
  }

  revalidatePath(path)
  flash(path, "ok", BULK_ACTION_MESSAGES.retried)
}

// ---------------------------------------------------------------------------
// 5) TOPLU NİHAİ İNSAN ONAYI
// ---------------------------------------------------------------------------

export interface BulkApprovalOutcome {
  stagingQuestionId: string
  candidatePosition: number
  status: "approved" | "failed" | "skipped"
  message: string
}

export interface BulkApprovalResult {
  ok: boolean
  approvedCount: number
  failedCount: number
  outcomes: BulkApprovalOutcome[]
}

const APPROVED_STATUSES = new Set([
  "promoted",
  "already_promoted",
  "idempotent_replay",
])

/**
 * Toplu nihai onay.
 *
 * - Yalnız mevcut sözleşmeye göre karara uygun adaylar işlenir; uygunluk
 *   SUNUCUDA yeniden türetilir (istemci bilgisi güvenilmez).
 * - Her aday için ayrı karar ve hata izi korunur; kısmi başarısızlık
 *   tüm başarı gibi sunulmaz.
 * - Mevcut karar akışı kullanılır (`review_and_promote_ai_question`).
 *   Onay → soru bankasına taşıma; öğrenciye yayın/aktivasyon YOKTUR.
 */
export async function bulkApproveCandidatesAction(
  formData: FormData
): Promise<BulkApprovalResult> {
  const batchId = parseBatchUuid(readField(formData, "batchId").trim())
  const candidateIds = parseBulkCandidateIds(readList(formData, "candidateIds"))
  const empty: BulkApprovalResult = {
    ok: false,
    approvedCount: 0,
    failedCount: 0,
    outcomes: [],
  }

  if (!batchId) {
    return { ...empty, outcomes: [], failedCount: 0 }
  }
  if (candidateIds.length === 0) {
    return {
      ...empty,
      outcomes: [
        {
          stagingQuestionId: "",
          candidatePosition: 0,
          status: "skipped",
          message: BULK_ACTION_MESSAGES.noSelection,
        },
      ],
    }
  }

  const supabase = await createClient()
  const { data: userData } = await supabase.auth.getUser()
  if (!userData.user) {
    return {
      ...empty,
      outcomes: [
        {
          stagingQuestionId: "",
          candidatePosition: 0,
          status: "skipped",
          message: BULK_ACTION_MESSAGES.authRequired,
        },
      ],
    }
  }
  if (!(await hasCandidateBatchReadPermission())) {
    return {
      ...empty,
      outcomes: [
        {
          stagingQuestionId: "",
          candidatePosition: 0,
          status: "skipped",
          message: BULK_ACTION_MESSAGES.forbidden,
        },
      ],
    }
  }

  const rpc = supabase.rpc.bind(supabase) as unknown as GenericRpc

  // Sunucu tarafı uygunluk yeniden türetimi
  const { data: statusData, error: statusError } = await rpc(
    "get_bulk_gate_control_status",
    { p_batch_id: batchId }
  )
  if (statusError) {
    return {
      ...empty,
      outcomes: [
        {
          stagingQuestionId: "",
          candidatePosition: 0,
          status: "skipped",
          message: BULK_ACTION_MESSAGES.generic,
        },
      ],
    }
  }

  const snapshot = mapBulkStatusSnapshot(statusData)
  const byStagingId = new Map(
    snapshot.candidates.map((row) => [row.stagingQuestionId, row])
  )

  const outcomes: BulkApprovalOutcome[] = []
  let approvedCount = 0
  let failedCount = 0

  for (const stagingQuestionId of candidateIds) {
    const row = byStagingId.get(stagingQuestionId)
    if (!row) {
      failedCount += 1
      outcomes.push({
        stagingQuestionId,
        candidatePosition: 0,
        status: "failed",
        message: BULK_ACTION_MESSAGES.batchNotFound,
      })
      continue
    }
    if (!isBulkApprovalEligible(row)) {
      outcomes.push({
        stagingQuestionId,
        candidatePosition: row.candidatePosition,
        status: "skipped",
        message: `Aday sözleşmeye göre onaya uygun değil (${bulkRowBlockerReason(row)}).`,
      })
      continue
    }

    const { data, error } = await rpc("review_and_promote_ai_question", {
      p_staging_question_id: stagingQuestionId,
      p_decision: "approve",
    })

    if (error) {
      failedCount += 1
      outcomes.push({
        stagingQuestionId,
        candidatePosition: row.candidatePosition,
        status: "failed",
        message: "Karar kaydedilemedi (sunucu reddi).",
      })
      continue
    }

    const status =
      typeof data === "object" && data !== null && "status" in data
        ? String((data as { status: unknown }).status)
        : ""

    if (!APPROVED_STATUSES.has(status)) {
      failedCount += 1
      outcomes.push({
        stagingQuestionId,
        candidatePosition: row.candidatePosition,
        status: "failed",
        message: `Beklenmeyen karar sonucu: ${status || "bilinmiyor"}.`,
      })
      continue
    }

    approvedCount += 1
    outcomes.push({
      stagingQuestionId,
      candidatePosition: row.candidatePosition,
      status: "approved",
      message:
        status === "promoted"
          ? "Onaylandı ve soru bankasına taşındı. Öğrenciye yayınlanmadı."
          : "Daha önce onaylanmış aday; yeni kayıt oluşturulmadı.",
    })
  }

  revalidatePath(listPath(batchId))
  revalidatePath(`/admin/candidate-batches/${batchId}`)

  return {
    ok: failedCount === 0 && approvedCount > 0,
    approvedCount,
    failedCount,
    outcomes,
  }
}
