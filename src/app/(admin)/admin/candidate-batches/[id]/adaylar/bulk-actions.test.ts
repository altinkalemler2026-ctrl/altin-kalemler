// @vitest-environment node
/**
 * WP-10 — Toplu kapı kontrol sunucu aksiyonu güvenlik sözleşme testleri.
 *
 * Kanıtlanan sözleşmeler (fail-closed):
 * - Oturum/izin yoksa hiçbir yazma RPC'si çağrılmaz.
 * - Kapsam sunucuda yeniden hesaplanır; istemcinin gönderdiği kapsam
 *   güvenilmez. Önizleme ile başlatma arasında kapsam değişirse başlatma
 *   reddedilir (mükerrer/eskimiş iş riski kapatılır).
 * - Toplu onay yalnız sözleşmeye uygun adaylar için karar RPC'sini çağırır;
 *   uygun olmayan aday ATLANIR (sahte onay yazılmaz).
 * - Kısmi başarısızlık tüm başarı gibi sunulmaz; aday bazlı sonuç ve hata
 *   izi döner.
 * - Ham DB hata mesajı kullanıcıya taşınmaz.
 * - Hiçbir yayın/aktivasyon/kasa fonksiyonu çağrılmaz.
 */

import { beforeEach, describe, expect, it, vi } from "vitest"

const rpcMock = vi.hoisted(() => vi.fn())
const getUserMock = vi.hoisted(() => vi.fn())
const createClientMock = vi.hoisted(() => vi.fn())
const revalidateMock = vi.hoisted(() => vi.fn())
const redirectMock = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`)
  })
)
const hasPermissionMock = vi.hoisted(() => vi.fn())

vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock }))
vi.mock("next/navigation", () => ({ redirect: redirectMock }))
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

import {
  bulkApproveCandidatesAction,
  previewBulkGatePlanAction,
  retryFailedBulkGateTasksAction,
  setBulkGateStopAction,
  startBulkGateControlAction,
} from "./bulk-actions"
import type { BulkCandidateGroup } from "@/lib/admin/bulk-gate-control"

const BATCH_ID = "7ea1ff55-2d0d-4e65-b4d0-cade3724f1e3"
const RUN_ID = "cccccccc-dddd-4eee-8fff-000000000001"
const READY_STAGING = "11111111-2222-4333-8444-555555555555"
const NOT_READY_STAGING = "99999999-2222-4333-8444-555555555555"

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

function baseFields(
  overrides: Record<string, string | string[]> = {}
): Record<string, string | string[]> {
  return {
    batchId: BATCH_ID,
    scope: "selection",
    model: "opencode-go/glm-5.3-flash",
    gates: ["answer"],
    ...overrides,
  }
}

function flashUrl(): string {
  const call = redirectMock.mock.calls.at(-1)
  expect(call).toBeDefined()
  return String(call![0])
}

function flashMessage(kind: "ok" | "error"): string {
  const url = new URL(flashUrl(), "http://localhost")
  return url.searchParams.get(kind) ?? ""
}

function rpcCalls(name: string): Array<Record<string, unknown>> {
  return rpcMock.mock.calls
    .filter((call) => call[0] === name)
    .map((call) => call[1] as Record<string, unknown>)
}

/**
 * Ham RPC aday satırı.
 *
 * Bu tip, migration 133 `get_bulk_gate_control_status` çıktısının SATIR
 * biçimini tanımlar (snake_case). Alan adları üretim mapper'ı
 * `mapBulkCandidateRow` (src/lib/admin/bulk-gate-control.ts) ile birebir
 * tutarlıdır: mapper bu satırı `BulkCandidateRow` DTO'suna çevirir.
 *
 * `readiness` alt alanları opsiyoneldir: ham RPC satırında eksik alan
 * mapper'da null/boş listeye çevrilir (tolerant davranış) — bu yüzden
 * "hazırlık" alanları olmadan da geçerli bir ham satır yazılabilir.
 */
interface RawBulkGateState {
  run_id?: string | null
  status?: string | null
  human_decision?: string | null
  human_review_required?: boolean | null
  consensus_quality_score?: number | null
  consensus_originality_score?: number | null
  consensus_total_seconds?: number | null
  solver_1_model?: string | null
  solver_2_model?: string | null
}

interface RawBulkReadiness {
  run_id?: string | null
  status?: string | null
  score?: number | null
  blockers?: string[]
  warnings?: string[]
  evaluated_at?: string | null
}

interface RawBulkTaskCounts {
  pending: number
  running: number
  completed: number
  failed: number
  skipped: number
}

interface RawBulkCandidateRow {
  staging_question_id: string
  candidate_position: number
  client_question_id: string | null
  staging_status: string | null
  grade_level: number | null
  subject_name: string | null
  topic_name: string | null
  subtopic_name: string | null
  outcome_code: string | null
  question_text: string | null
  options: {
    A: string | null
    B: string | null
    C: string | null
    D: string | null
    E: string | null
  }
  gates: Record<string, RawBulkGateState>
  readiness: RawBulkReadiness
  bulk: RawBulkTaskCounts
  /** SQL sınıflandırmasının ürettiği grup kodu (migration 133 `bulk_gate_classify`). */
  group: BulkCandidateGroup
}

function readyCandidateRow(
  stagingId: string,
  position: number
): RawBulkCandidateRow {
  return {
    staging_question_id: stagingId,
    candidate_position: position,
    client_question_id: "M9-ILK-001",
    staging_status: "needs_review",
    grade_level: 9,
    subject_name: "Matematik",
    topic_name: "Sayılar",
    subtopic_name: null,
    outcome_code: "MAT.9.1.1",
    question_text: "Soru metni",
    options: { A: "1", B: "2", C: "3", D: "4", E: "5" },
    gates: {
      answer: { run_id: "r1", status: "verified" },
      curriculum: { run_id: "r2", status: "verified" },
      quality: { run_id: "r3", status: "verified" },
      solve_time: { run_id: "r4", status: "verified" },
      originality: { run_id: "r5", status: "verified" },
    },
    readiness: {
      run_id: "r6",
      status: "ready_for_human_review",
      score: 1,
      blockers: [],
      warnings: [],
      evaluated_at: null,
    },
    bulk: { pending: 0, running: 0, completed: 3, failed: 0, skipped: 0 },
    group: "ready_for_approval",
  }
}

beforeEach(() => {
  rpcMock.mockReset()
  getUserMock.mockReset()
  redirectMock.mockClear()
  revalidateMock.mockReset()
  hasPermissionMock.mockReset()
  createClientMock.mockReset()

  getUserMock.mockResolvedValue({ data: { user: { id: "user-1" } } })
  hasPermissionMock.mockResolvedValue(true)
  createClientMock.mockResolvedValue({
    rpc: rpcMock,
    auth: { getUser: getUserMock },
  })
})

describe("previewBulkGatePlanAction", () => {
  it("oturum yoksa yazma yapmadan hata döner", async () => {
    getUserMock.mockResolvedValue({ data: { user: null } })
    const result = await previewBulkGatePlanAction(
      formData(baseFields({ candidateIds: [READY_STAGING] }))
    )
    expect(result.ok).toBe(false)
    expect(rpcMock).not.toHaveBeenCalled()
  })

  it("izin yoksa plan RPC'si çağrılmaz", async () => {
    hasPermissionMock.mockResolvedValue(false)
    const result = await previewBulkGatePlanAction(
      formData(baseFields({ candidateIds: [READY_STAGING] }))
    )
    expect(result.ok).toBe(false)
    expect(rpcMock).not.toHaveBeenCalled()
  })

  it("seçim kapsamında aday seçilmeden plan üretilmez", async () => {
    const result = await previewBulkGatePlanAction(formData(baseFields()))
    expect(result.ok).toBe(false)
    expect(rpcMock).not.toHaveBeenCalled()
  })

  it("seçim kapsamını sunucuya aday kimlikleriyle iletir", async () => {
    rpcMock.mockResolvedValue({
      data: { batch_candidate_count: 79, selected_candidate_count: 1, tasks: [] },
      error: null,
    })
    const result = await previewBulkGatePlanAction(
      formData(baseFields({ candidateIds: [READY_STAGING] }))
    )
    expect(result.ok).toBe(true)
    const calls = rpcCalls("plan_bulk_gate_control")
    expect(calls).toHaveLength(1)
    expect(calls[0]!.p_scope).toBe("selection")
    expect(calls[0]!.p_candidate_ids).toEqual([READY_STAGING])
  })

  it("filtre kapsamında grup filtresini sunucuya iletir", async () => {
    rpcMock.mockResolvedValue({ data: {}, error: null })
    await previewBulkGatePlanAction(
      formData(baseFields({ scope: "filter", groupFilter: "waiting" }))
    )
    const calls = rpcCalls("plan_bulk_gate_control")
    expect(calls[0]!.p_scope).toBe("filter")
    expect(calls[0]!.p_group_filter).toBe("waiting")
  })

  it("RPC hatasında ham DB mesajını sızdırmaz", async () => {
    rpcMock.mockResolvedValue({
      data: null,
      error: { message: "relation \"secret_table\" does not exist" },
    })
    const result = await previewBulkGatePlanAction(
      formData(baseFields({ candidateIds: [READY_STAGING] }))
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.message).not.toContain("secret_table")
      expect(result.message).toContain("şu anda")
    }
  })

  it("beyaz listede olmayan modelle plan üretilmez", async () => {
    const result = await previewBulkGatePlanAction(
      formData(
        baseFields({
          candidateIds: [READY_STAGING],
          model: "opencode-go/serbest-model",
        })
      )
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.message).toContain("tanımlı değil")
    }
    expect(rpcMock).not.toHaveBeenCalled()
  })
})

describe("startBulkGateControlAction", () => {
  it("izin yoksa start RPC'si çağrılmaz", async () => {
    hasPermissionMock.mockResolvedValue(false)
    await expect(
      startBulkGateControlAction(
        formData(baseFields({ candidateIds: [READY_STAGING], confirmCalls: "1" }))
      )
    ).rejects.toThrow("NEXT_REDIRECT")
    expect(rpcCalls("start_bulk_gate_control")).toHaveLength(0)
    expect(flashMessage("error")).toContain("yetkiniz yok")
  })

  it("kapsam değiştiyse başlatmayı reddeder", async () => {    rpcMock.mockImplementation((name: string) => {
      if (name === "plan_bulk_gate_control") {
        return Promise.resolve({
          data: { planned_model_calls: 5, selected_candidate_count: 5 },
          error: null,
        })
      }
      return Promise.resolve({ data: null, error: null })
    })
    await expect(
      startBulkGateControlAction(
        formData(baseFields({ candidateIds: [READY_STAGING], confirmCalls: "3" }))
      )
    ).rejects.toThrow("NEXT_REDIRECT")
    expect(rpcCalls("start_bulk_gate_control")).toHaveLength(0)
    expect(flashMessage("error")).toContain("Kapsam önizlemeden sonra değişti")
  })

  it("beyaz listede olmayan modelle başlatma yapılmaz", async () => {
    await expect(
      startBulkGateControlAction(
        formData(
          baseFields({
            candidateIds: [READY_STAGING],
            confirmCalls: "1",
            model: "opencode-go/serbest-model",
          })
        )
      )
    ).rejects.toThrow("NEXT_REDIRECT")
    expect(rpcCalls("plan_bulk_gate_control")).toHaveLength(0)
    expect(rpcCalls("start_bulk_gate_control")).toHaveLength(0)
    expect(flashMessage("error")).toContain("tanımlı değil")
  })

  it("onaylanan kapsamla start RPC'sini çağırır", async () => {
    rpcMock.mockImplementation((name: string) => {
      if (name === "plan_bulk_gate_control") {
        return Promise.resolve({
          data: { planned_model_calls: 3, selected_candidate_count: 3 },
          error: null,
        })
      }
      return Promise.resolve({
        data: { planned_model_calls: 3, selected_candidate_count: 3 },
        error: null,
      })
    })
    await expect(
      startBulkGateControlAction(
        formData(baseFields({ candidateIds: [READY_STAGING], confirmCalls: "3" }))
      )
    ).rejects.toThrow("NEXT_REDIRECT")
    const calls = rpcCalls("start_bulk_gate_control")
    expect(calls).toHaveLength(1)
    expect(calls[0]!.p_model).toBe("opencode-go/glm-5.3-flash")
    expect(flashMessage("ok")).toContain("Toplu kontrol başlatıldı")
  })
})

describe("setBulkGateStopAction", () => {
  it("durdur isteğinde stop=true gönderir", async () => {
    rpcMock.mockResolvedValue({ data: {}, error: null })
    await expect(
      setBulkGateStopAction(
        formData({ batchId: BATCH_ID, bulkRunId: RUN_ID, stop: "1" })
      )
    ).rejects.toThrow("NEXT_REDIRECT")
    const calls = rpcCalls("set_bulk_gate_control_stop")
    expect(calls[0]!.p_stop).toBe(true)
    expect(flashMessage("ok")).toContain("durduruldu")
  })

  it("devam isteğinde stop=false gönderir", async () => {
    rpcMock.mockResolvedValue({ data: {}, error: null })
    await expect(
      setBulkGateStopAction(
        formData({ batchId: BATCH_ID, bulkRunId: RUN_ID, stop: "0" })
      )
    ).rejects.toThrow("NEXT_REDIRECT")
    const calls = rpcCalls("set_bulk_gate_control_stop")
    expect(calls[0]!.p_stop).toBe(false)
    expect(flashMessage("ok")).toContain("devam")
  })
})

describe("retryFailedBulkGateTasksAction", () => {
  it("başarısız görevlerin yeniden kuyruğa alınmasını ister", async () => {
    rpcMock.mockResolvedValue({ data: {}, error: null })
    await expect(
      retryFailedBulkGateTasksAction(
        formData({ batchId: BATCH_ID, bulkRunId: RUN_ID })
      )
    ).rejects.toThrow("NEXT_REDIRECT")
    expect(rpcCalls("retry_failed_bulk_gate_tasks")).toHaveLength(1)
    expect(flashMessage("ok")).toContain("yeniden kuyruğa alındı")
  })
})

describe("bulkApproveCandidatesAction", () => {
  it("uygun olmayan aday için karar RPC'si çağırmaz", async () => {
    rpcMock.mockImplementation((name: string) => {
      if (name === "get_bulk_gate_control_status") {
        return Promise.resolve({
          data: {
            candidates: [
              readyCandidateRow(READY_STAGING, 1),
              {
                ...readyCandidateRow(NOT_READY_STAGING, 2),
                group: "human_pending",
                readiness: {
                  status: "human_review_required",
                  score: 0.5,
                  blockers: ["question_quality_not_passed"],
                },
              },
            ],
          },
          error: null,
        })
      }
      return Promise.resolve({ data: { status: "promoted" }, error: null })
    })

    const result = await bulkApproveCandidatesAction(
      formData({ batchId: BATCH_ID, candidateIds: [NOT_READY_STAGING] })
    )

    expect(result.approvedCount).toBe(0)
    expect(result.outcomes[0]!.status).toBe("skipped")
    expect(rpcCalls("review_and_promote_ai_question")).toHaveLength(0)
  })

  it("uygun aday için mevcut karar akışını çağırır", async () => {
    rpcMock.mockImplementation((name: string) => {
      if (name === "get_bulk_gate_control_status") {
        return Promise.resolve({
          data: { candidates: [readyCandidateRow(READY_STAGING, 1)] },
          error: null,
        })
      }
      return Promise.resolve({ data: { status: "promoted" }, error: null })
    })

    const result = await bulkApproveCandidatesAction(
      formData({ batchId: BATCH_ID, candidateIds: [READY_STAGING] })
    )

    expect(result.ok).toBe(true)
    expect(result.approvedCount).toBe(1)
    const calls = rpcCalls("review_and_promote_ai_question")
    expect(calls).toHaveLength(1)
    expect(calls[0]!.p_decision).toBe("approve")
    expect(calls[0]!.p_staging_question_id).toBe(READY_STAGING)
  })

  it("kısmi başarısızlığı tüm başarı gibi sunmaz", async () => {
    rpcMock.mockImplementation((name: string) => {
      if (name === "get_bulk_gate_control_status") {
        return Promise.resolve({
          data: {
            candidates: [
              readyCandidateRow(READY_STAGING, 1),
              readyCandidateRow(NOT_READY_STAGING, 2),
            ],
          },
          error: null,
        })
      }
      if (name === "review_and_promote_ai_question") {
        return Promise.resolve({
          data: null,
          error: { message: "kapı kapalı" },
        })
      }
      return Promise.resolve({ data: null, error: null })
    })

    const result = await bulkApproveCandidatesAction(
      formData({
        batchId: BATCH_ID,
        candidateIds: [READY_STAGING, NOT_READY_STAGING],
      })
    )

    expect(result.ok).toBe(false)
    expect(result.approvedCount).toBe(0)
    expect(result.failedCount).toBe(2)
    expect(result.outcomes.every((entry) => entry.status === "failed")).toBe(true)
    expect(JSON.stringify(result)).not.toContain("kapı kapalı")
  })
})
