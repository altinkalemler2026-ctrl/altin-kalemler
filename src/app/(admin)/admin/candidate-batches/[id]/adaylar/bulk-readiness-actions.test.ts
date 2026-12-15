// @vitest-environment node
/**
 * AK-BULK-READINESS-01 — Toplu hazırlık değerlendirmesi güvenlik sözleşmesi.
 *
 * Kanıtlanan sözleşmeler (fail-closed):
 * - Oturum/okuma/yazma yetkisi yoksa evaluate RPC'si HİÇ çağrılmaz.
 * - Kapsam sunucuda `get_bulk_gate_control_status` ile yeniden türetilir;
 *   pakette görünmeyen aday rejected olur, evaluate edilmez.
 * - Geçersiz UUID'ler ayrıştırıcıda düşer; tekrarlanan UUID tek çağrı üretir.
 * - Azami paket büyüklüğü (100) aşılırsa hiçbir aday işlenmez.
 * - Her adayın gerçek readiness sonucu (durum + skor + blocker) ayrı döner;
 *   insan kapısı eksik aday otomatik başarılı sayılmaz.
 * - Kısmi başarı `ok=true` olmaz; aday bazlı gerekçeler korunur.
 * - Ham DB hatası kullanıcıya taşınmaz (mapGateRpcError).
 * - Karar/onay/yayın/kasa yüzeylerine hiçbir çağrı gitmez; doğrudan tablo
 *   erişimi (from) yoktur. Sıra deterministiktir (aday konumuna göre).
 *
 * Not: readiness algoritmasının kendisi (eşikler, 1.0000 şartı) bu modülde
 * YOKTUR — migration 038'in kendi testli motorundadır; bu dosya yalnız
 * toplu bağlantı katmanını sınar.
 */

import { beforeEach, describe, expect, it, vi } from "vitest"

const rpcMock = vi.hoisted(() => vi.fn())
const getUserMock = vi.hoisted(() => vi.fn())
const createClientMock = vi.hoisted(() => vi.fn())
const revalidateMock = vi.hoisted(() => vi.fn())
const fromMock = vi.hoisted(() => vi.fn())
const hasPermissionMock = vi.hoisted(() => vi.fn())

vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock }))
vi.mock("next/cache", () => ({ revalidatePath: revalidateMock }))
vi.mock("@/lib/admin/candidate-batches", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/lib/admin/candidate-batches")
  >()
  return {
    ...actual,
    hasCandidateBatchReadPermission: hasPermissionMock,
  }
})

import { evaluateBulkReadinessAction } from "./bulk-readiness-actions"

const BATCH_ID = "4723d8fa-20b5-469d-a50b-344033d6b16a"
const READY_ID = "11111111-2222-4333-8444-555555555555"
const HUMAN_PENDING_ID = "22222222-2222-4333-8444-555555555555"
const QUALITY_FAIL_ID = "33333333-2222-4333-8444-555555555555"
const FOREIGN_ID = "44444444-2222-4333-8444-555555555555"
const INVALID_ID = "not-a-uuid"

function formData(fields: Record<string, string | string[]>): FormData {
  const data = new FormData()
  for (const [key, value] of Object.entries(fields)) {
    if (Array.isArray(value)) {
      for (const entry of value) data.append(key, entry)
    } else {
      data.set(key, value)
    }
  }
  return data
}

function rpcCalls(name: string): Array<Record<string, unknown>> {
  return rpcMock.mock.calls
    .filter((call) => call[0] === name)
    .map((call) => call[1] as Record<string, unknown>)
}

function snapshotRows() {
  // get_bulk_gate_control_status ham satırları: yalnız kimlik+konum
  // mapper için zorunludur (mapBulkCandidateRow toleranstır).
  return [
    {
      staging_question_id: READY_ID,
      candidate_position: 1,
      staging_status: "needs_review",
      readiness: { status: "ready_for_human_review", score: 1, blockers: [] },
      group: "ready_for_approval",
    },
    {
      staging_question_id: HUMAN_PENDING_ID,
      candidate_position: 2,
      staging_status: "validating",
      readiness: { status: "human_review_required", score: 0.4, blockers: [] },
      group: "human_pending",
    },
    {
      staging_question_id: QUALITY_FAIL_ID,
      candidate_position: 3,
      staging_status: "validating",
      readiness: { status: "human_review_required", score: 0.4, blockers: [] },
      group: "needs_fix",
    },
  ]
}

function evaluateResponse(status: string, score: number, blockers: unknown[] = []) {
  return {
    data: {
      readiness_run_id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      readiness_status: status,
      readiness_score: score,
      blocking_reasons: blockers,
      gates: {},
    },
    error: null,
  }
}

function defaultRpcRouter() {
  rpcMock.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === "teacher_review_admin_has_permission") {
      return { data: true, error: null }
    }
    if (name === "get_bulk_gate_control_status") {
      return { data: { candidates: snapshotRows(), runs: [], tasks: [] }, error: null }
    }
    if (name === "evaluate_ai_question_readiness") {
      switch (args.p_staging_question_id) {
        case READY_ID:
          return evaluateResponse("ready_for_human_review", 1)
        case HUMAN_PENDING_ID:
          return evaluateResponse("human_review_required", 0.8, [
            { code: "originality_verification_not_passed", status: "waiting_reviewer_1" },
          ])
        case QUALITY_FAIL_ID:
          return evaluateResponse("human_review_required", 0.6, [
            { code: "question_quality_not_passed", status: "rejected" },
          ])
        default:
          return { data: null, error: { message: "Staging question not found." } }
      }
    }
    return { data: null, error: { message: `beklenmeyen RPC: ${name}` } }
  })
}

beforeEach(() => {
  rpcMock.mockReset()
  getUserMock.mockReset()
  revalidateMock.mockReset()
  fromMock.mockReset()
  hasPermissionMock.mockReset()
  createClientMock.mockReset()

  getUserMock.mockResolvedValue({ data: { user: { id: "user-1" } } })
  hasPermissionMock.mockResolvedValue(true)
  createClientMock.mockResolvedValue({
    rpc: rpcMock,
    auth: { getUser: getUserMock },
    from: fromMock,
  })
  defaultRpcRouter()
})

describe("evaluateBulkReadinessAction — yeti ve oturum (fail-closed)", () => {
  it("oturum yoksa hiçbir RPC çağrılmaz", async () => {
    getUserMock.mockResolvedValue({ data: { user: null } })
    const result = await evaluateBulkReadinessAction(
      formData({ batchId: BATCH_ID, candidateIds: [READY_ID] })
    )
    expect(result.ok).toBe(false)
    expect(result.message).toContain("giriş yapmalısınız")
    expect(rpcMock).not.toHaveBeenCalled()
  })

  it("paket okuma yetkisi yoksa evaluate edilmez", async () => {
    hasPermissionMock.mockResolvedValue(false)
    const result = await evaluateBulkReadinessAction(
      formData({ batchId: BATCH_ID, candidateIds: [READY_ID] })
    )
    expect(result.ok).toBe(false)
    expect(rpcCalls("evaluate_ai_question_readiness")).toHaveLength(0)
  })

  it("üç değerlendirme yetkisi de yoksa evaluate RPC'si çağrılmaz", async () => {
    rpcMock.mockImplementation(async (name: string) => {
      if (name === "teacher_review_admin_has_permission") return { data: false, error: null }
      if (name === "get_bulk_gate_control_status") {
        return { data: { candidates: snapshotRows(), runs: [], tasks: [] }, error: null }
      }
      return { data: null, error: { message: "yetkisiz" } }
    })
    const result = await evaluateBulkReadinessAction(
      formData({ batchId: BATCH_ID, candidateIds: [READY_ID] })
    )
    expect(result.message).toContain("ai.manage")
    expect(rpcCalls("evaluate_ai_question_readiness")).toHaveLength(0)
  })
})

describe("evaluateBulkReadinessAction — girdi sağlığı", () => {
  it("geçersiz UUID ayrıştırıcıda düşer; geçersiz listeden tek aday işlenir", async () => {
    const result = await evaluateBulkReadinessAction(
      formData({ batchId: BATCH_ID, candidateIds: [INVALID_ID, READY_ID] })
    )
    const calls = rpcCalls("evaluate_ai_question_readiness")
    expect(calls).toHaveLength(1)
    expect(calls[0]!.p_staging_question_id).toBe(READY_ID)
    expect(result.rejectedCount).toBe(0) // geçersiz UUID kapsam dışı, sessiz filtre
  })

  it("yalnız geçersiz UUID varsa hiçbir RPC yazması olmaz", async () => {
    const result = await evaluateBulkReadinessAction(
      formData({ batchId: BATCH_ID, candidateIds: [INVALID_ID] })
    )
    expect(result.ok).toBe(false)
    expect(result.message).toContain("aday seçilmedi")
    expect(rpcCalls("evaluate_ai_question_readiness")).toHaveLength(0)
  })

  it("tekrarlanan UUID tek değerlendirme üretir (idempotent iş planı)", async () => {
    const result = await evaluateBulkReadinessAction(
      formData({ batchId: BATCH_ID, candidateIds: [READY_ID, READY_ID, READY_ID] })
    )
    expect(rpcCalls("evaluate_ai_question_readiness")).toHaveLength(1)
    expect(result.results).toHaveLength(1)
  })

  it("seçim boşsa işlem başlamaz", async () => {
    const result = await evaluateBulkReadinessAction(
      formData({ batchId: BATCH_ID })
    )
    expect(result.ok).toBe(false)
    expect(rpcCalls("evaluate_ai_question_readiness")).toHaveLength(0)
  })

  it("100 aday limiti: limit aşımında hiçbir aday değerlendirilmez", async () => {
    const ids = Array.from({ length: 101 }, (_, i) =>
      `55555555-0000-4000-8000-${String(i).padStart(12, "0")}`
    )
    const result = await evaluateBulkReadinessAction(
      formData({ batchId: BATCH_ID, candidateIds: ids })
    )
    expect(result.ok).toBe(false)
    expect(result.message).toContain("100")
    expect(rpcCalls("evaluate_ai_question_readiness")).toHaveLength(0)
  })
})

describe("evaluateBulkReadinessAction — kapsam sunucuda yeniden türetilir", () => {
  it("pakette görünmeyen aday rejected olur, evaluate edilmez", async () => {
    const result = await evaluateBulkReadinessAction(
      formData({ batchId: BATCH_ID, candidateIds: [FOREIGN_ID, READY_ID] })
    )
    expect(result.rejectedCount).toBe(1)
    expect(result.results.find((r) => r.stagingQuestionId === FOREIGN_ID)?.status).toBe(
      "rejected"
    )
    expect(result.ok).toBe(false)
    const calls = rpcCalls("evaluate_ai_question_readiness")
    expect(calls.map((c) => c.p_staging_question_id)).toEqual([READY_ID])
  })
})

describe("evaluateBulkReadinessAction — gerçek sonuç ve insan kapısı dürüstlüğü", () => {
  it("bütün kapıları geçmiş aday 1.0000/ready_for_human_review döner", async () => {
    const result = await evaluateBulkReadinessAction(
      formData({ batchId: BATCH_ID, candidateIds: [READY_ID] })
    )
    expect(result.ok).toBe(true)
    expect(result.readyCount).toBe(1)
    expect(result.results[0]!.readinessScore).toBe(1)
    expect(result.results[0]!.readinessStatus).toBe("ready_for_human_review")
    expect(result.results[0]!.message).toContain("yönetici onayı bekliyor")
  })

  it("eksik özgünlük/cevap/müfredat/süre otomatik başarılı sayılmaz; blocker taşınır", async () => {
    const result = await evaluateBulkReadinessAction(
      formData({ batchId: BATCH_ID, candidateIds: [HUMAN_PENDING_ID] })
    )
    const row = result.results[0]!
    expect(row.status).toBe("evaluated")
    expect(row.readinessStatus).toBe("human_review_required")
    expect(row.readinessScore).toBe(0.8)
    expect(row.blockers).toContain("originality_verification_not_passed")
    expect(result.readyCount).toBe(0)
  })

  it("kalite başarısızlığı ayrı gerekçeyle raporlanır", async () => {
    const result = await evaluateBulkReadinessAction(
      formData({ batchId: BATCH_ID, candidateIds: [QUALITY_FAIL_ID] })
    )
    expect(result.results[0]!.blockers).toContain("question_quality_not_passed")
    expect(result.readyCount).toBe(0)
  })

  it("kısmi başarı ok=true olmaz; her adayın sonucu ayrı kalır", async () => {
    const result = await evaluateBulkReadinessAction(
      formData({
        batchId: BATCH_ID,
        candidateIds: [READY_ID, HUMAN_PENDING_ID, QUALITY_FAIL_ID, FOREIGN_ID],
      })
    )
    expect(result.ok).toBe(false)
    expect(result.evaluatedCount).toBe(3)
    expect(result.rejectedCount).toBe(1)
    expect(result.readyCount).toBe(1)
    expect(result.results).toHaveLength(4)
    expect(result.results.map((r) => r.stagingQuestionId)).toEqual([
      READY_ID,
      HUMAN_PENDING_ID,
      QUALITY_FAIL_ID,
      FOREIGN_ID,
    ])
  })

  it("RPC hatası ham mesaj taşımadan failed olur, diğer adaylar işlenir", async () => {
    rpcMock.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === "teacher_review_admin_has_permission") return { data: true, error: null }
      if (name === "get_bulk_gate_control_status") {
        return { data: { candidates: snapshotRows(), runs: [], tasks: [] }, error: null }
      }
      if (name === "evaluate_ai_question_readiness") {
        if (args.p_staging_question_id === READY_ID) {
          return { data: null, error: { message: "AI management or question permission required." } }
        }
        return evaluateResponse("ready_for_human_review", 1)
      }
      return { data: null, error: { message: "beklenmeyen" } }
    })
    const result = await evaluateBulkReadinessAction(
      formData({ batchId: BATCH_ID, candidateIds: [READY_ID, HUMAN_PENDING_ID] })
    )
    const failed = result.results.find((r) => r.stagingQuestionId === READY_ID)!
    expect(failed.status).toBe("failed")
    expect(failed.message).not.toContain("AI management")
    expect(result.failedCount).toBe(1)
    expect(result.ok).toBe(false)
    // Hat izolasyonu: diğer aday yine de değerlendirildi
    expect(
      result.results.find((r) => r.stagingQuestionId === HUMAN_PENDING_ID)!.status
    ).toBe("evaluated")
  })

  it("iş sırası deterministiktir: aday konumuna göre", async () => {
    const result = await evaluateBulkReadinessAction(
      formData({
        batchId: BATCH_ID,
        candidateIds: [QUALITY_FAIL_ID, READY_ID, HUMAN_PENDING_ID], // karışık giriş
      })
    )
    expect(result.results.map((r) => r.candidatePosition)).toEqual([1, 2, 3])
  })
})

describe("evaluateBulk_READINESS — yüzey izolasyonu ve tekrar", () => {
  it("karar/onay/aktivasyon/kasa RPC'leri ve doğrudan tablo erişimi HİÇ çağrılmaz", async () => {
    await evaluateBulkReadinessAction(
      formData({
        batchId: BATCH_ID,
        candidateIds: [READY_ID, HUMAN_PENDING_ID, QUALITY_FAIL_ID],
      })
    )
    const names = rpcMock.mock.calls.map((call) => String(call[0]))
    for (const forbidden of [
      "review_and_promote_ai_question",
      "activate_question_for_students",
      "assign_vault_memberships",
      "bulk_approve_candidates",
      "start_bulk_gate_control",
    ]) {
      expect(names).not.toContain(forbidden)
    }
    expect(fromMock).not.toHaveBeenCalled()
  })

  it("tekrar çalıştırma güvenlidir: iki koşuda iki kez evaluate, kararlı sonuç", async () => {
    const first = await evaluateBulkReadinessAction(
      formData({ batchId: BATCH_ID, candidateIds: [READY_ID] })
    )
    const second = await evaluateBulkReadinessAction(
      formData({ batchId: BATCH_ID, candidateIds: [READY_ID] })
    )
    expect(rpcCalls("evaluate_ai_question_readiness")).toHaveLength(2)
    expect(second.results[0]!.readinessStatus).toBe(first.results[0]!.readinessStatus)
    expect(second.ok).toBe(true)
  })

  it("yalnız admin rotaları yeniden doğrulanır", async () => {
    await evaluateBulkReadinessAction(
      formData({ batchId: BATCH_ID, candidateIds: [READY_ID] })
    )
    const paths = revalidateMock.mock.calls.map((call) => String(call[0]))
    expect(paths.length).toBeGreaterThan(0)
    for (const path of paths) expect(path.startsWith("/admin/")).toBe(true)
  })
})
