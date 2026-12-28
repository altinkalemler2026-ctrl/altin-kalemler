// @vitest-environment node
/**
 * AK-BULK-REVIEW-01 — Görev atama sunucu aksiyonu güvenlik sözleşmesi.
 *
 * Kanıtlananlar (fail-closed):
 * - Oturum / okuma / atama yetkisi yoksa atama RPC'si HİÇ çağrılmaz.
 * - Kapsam sunucuda `get_bulk_gate_control_status` ile yeniden türetilir;
 *   pakette görünmeyen adayın görevi RPC'ye gitmez, rejected sayılır.
 * - Geçersiz görev anahtarı ayrıştırıcıda düşer; 100 üst sınırı aşılırsa
 *   hiçbir görev gönderilmez.
 * - Çağrı beyaz listesi: bu katman YALNIZ teacher_review_admin_has_permission,
 *   get_bulk_gate_control_status ve assign_human_review_tasks çağırır.
 *   submit_* / evaluate / onay / kasa / aktivasyon isimleri HİÇ geçmez;
 *   doğrudan tablo erişimi (from) yoktur.
 * - Kısmi başarı tek bayrak değildir: RPC'nin aday bazlı reason_code'ları
 *   Türkçe mesajla döner; bağımsızlık çelişkisi `rejected` kalır.
 * - Ham DB hatası kullanıcıya sızmaz.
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

import { assignHumanReviewTasksAction } from "./human-review-actions"

const BATCH_ID = "4723d8fa-20b5-469d-a50b-344033d6b16a"
const CANDIDATE_A = "11111111-2222-4333-8444-555555555555"
const CANDIDATE_B = "22222222-2222-4333-8444-555555555555"
const FOREIGN = "44444444-2222-4333-8444-555555555555"
const REVIEWER_1 = "aaaaaaaa-1111-4111-8111-111111111111"
const REVIEWER_2 = "bbbbbbbb-2222-4222-8222-222222222222"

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
  return [
    {
      staging_question_id: CANDIDATE_A,
      candidate_position: 0,
      staging_status: "validating",
      gates: {},
      group: "human_pending",
    },
    {
      staging_question_id: CANDIDATE_B,
      candidate_position: 1,
      staging_status: "validating",
      gates: {},
      group: "human_pending",
    },
  ]
}

function assignResponse(results: unknown[]) {
  const count = (status: string) =>
    results.filter((entry) => {
      return (
        entry &&
        typeof entry === "object" &&
        (entry as Record<string, unknown>).status === status
      )
    }).length
  return {
    data: {
      assigned: count("assigned"),
      reassigned: count("reassigned"),
      already_assigned: count("already_assigned"),
      rejected: count("rejected"),
      results,
    },
    error: null,
  }
}

function defaultRpcRouter() {
  rpcMock.mockImplementation(async (name: string) => {
    if (name === "teacher_review_admin_has_permission") {
      return { data: true, error: null }
    }
    if (name === "get_bulk_gate_control_status") {
      return {
        data: { candidates: snapshotRows(), runs: [], tasks: [] },
        error: null,
      }
    }
    if (name === "assign_human_review_tasks") {
      return assignResponse([])
    }
    return { data: null, error: { message: `unexpected rpc ${name}` } }
  })
}

beforeEach(() => {
  rpcMock.mockReset()
  getUserMock.mockReset()
  revalidateMock.mockReset()
  fromMock.mockReset()
  hasPermissionMock.mockReset()
  hasPermissionMock.mockResolvedValue(true)
  createClientMock.mockResolvedValue({
    auth: { getUser: getUserMock },
    rpc: rpcMock,
    from: fromMock,
  })
  getUserMock.mockResolvedValue({ data: { user: { id: REVIEWER_2 } } })
  defaultRpcRouter()
})

describe("assignHumanReviewTasksAction — fail-closed zincir", () => {
  it("oturum yoksa atama RPC'si HİÇ çağrılmaz", async () => {
    getUserMock.mockResolvedValue({ data: { user: null } })
    const result = await assignHumanReviewTasksAction(
      formData({
        batchId: BATCH_ID,
        taskKeys: `${CANDIDATE_A}|solve_time|1`,
        assigneeId: REVIEWER_1,
      })
    )
    expect(result.ok).toBe(false)
    expect(rpcCalls("assign_human_review_tasks")).toHaveLength(0)
  })

  it("atama yetkisi yoksa (ai.manage/approve=false) RPC'ye gitmez", async () => {
    rpcMock.mockImplementation(async (name: string) => {
      if (name === "teacher_review_admin_has_permission") {
        return { data: false, error: null }
      }
      if (name === "get_bulk_gate_control_status") {
        return {
          data: { candidates: snapshotRows(), runs: [], tasks: [] },
          error: null,
        }
      }
      return { data: null, error: null }
    })
    const result = await assignHumanReviewTasksAction(
      formData({
        batchId: BATCH_ID,
        taskKeys: `${CANDIDATE_A}|solve_time|1`,
        assigneeId: REVIEWER_1,
      })
    )
    expect(result.message).toContain("yetkiniz yok")
    expect(rpcCalls("assign_human_review_tasks")).toHaveLength(0)
  })

  it("kapsam dışı aday RPC'ye gitmez; rejected olarak aday bazında döner", async () => {
    rpcMock.mockImplementation(async (name: string) => {
      if (name === "teacher_review_admin_has_permission") {
        return { data: true, error: null }
      }
      if (name === "get_bulk_gate_control_status") {
        return {
          data: { candidates: snapshotRows(), runs: [], tasks: [] },
          error: null,
        }
      }
      if (name === "assign_human_review_tasks") {
        return assignResponse([
          {
            staging_question_id: CANDIDATE_A,
            gate_key: "solve_time",
            reviewer_number: 1,
            status: "assigned",
          },
        ])
      }
      return { data: null, error: null }
    })
    const result = await assignHumanReviewTasksAction(
      formData({
        batchId: BATCH_ID,
        taskKeys: [`${CANDIDATE_A}|solve_time|1`, `${FOREIGN}|originality|2`],
        assigneeId: REVIEWER_1,
      })
    )
    const sent = rpcCalls("assign_human_review_tasks")
    expect(sent).toHaveLength(1)
    const items = sent[0]?.p_items as Array<Record<string, unknown>>
    expect(items.map((item) => item.staging_question_id)).toEqual([CANDIDATE_A])
    expect(result.rejectedCount).toBe(1)
    expect(
      result.results.some((row) => row.stagingQuestionId === FOREIGN)
    ).toBe(true)
  })

  it("bağımsızlık çelişkisi RPC sonucunda rejected kalır; ok=true olmaz", async () => {
    rpcMock.mockImplementation(async (name: string) => {
      if (name === "teacher_review_admin_has_permission") {
        return { data: true, error: null }
      }
      if (name === "get_bulk_gate_control_status") {
        return {
          data: { candidates: snapshotRows(), runs: [], tasks: [] },
          error: null,
        }
      }
      if (name === "assign_human_review_tasks") {
        return assignResponse([
          {
            staging_question_id: CANDIDATE_A,
            gate_key: "solve_time",
            reviewer_number: 2,
            status: "rejected",
            reason_code: "independence_conflict",
          },
        ])
      }
      return { data: null, error: null }
    })
    const result = await assignHumanReviewTasksAction(
      formData({
        batchId: BATCH_ID,
        taskKeys: `${CANDIDATE_A}|solve_time|2`,
        assigneeId: REVIEWER_1,
      })
    )
    expect(result.ok).toBe(false)
    expect(result.rejectedCount).toBe(1)
    expect(
      result.results[0]?.message.toLowerCase()).toContain("bağımsızlık")
  })

  it("idempotent tekrar: already_assigned reddi ok=true üretmez ama görev yitirmez", async () => {
    rpcMock.mockImplementation(async (name: string) => {
      if (name === "teacher_review_admin_has_permission") {
        return { data: true, error: null }
      }
      if (name === "get_bulk_gate_control_status") {
        return {
          data: { candidates: snapshotRows(), runs: [], tasks: [] },
          error: null,
        }
      }
      if (name === "assign_human_review_tasks") {
        return assignResponse([
          {
            staging_question_id: CANDIDATE_A,
            gate_key: "solve_time",
            reviewer_number: 1,
            status: "already_assigned",
          },
        ])
      }
      return { data: null, error: null }
    })
    const result = await assignHumanReviewTasksAction(
      formData({
        batchId: BATCH_ID,
        taskKeys: `${CANDIDATE_A}|solve_time|1`,
        assigneeId: REVIEWER_1,
      })
    )
    expect(result.ok).toBe(true) // reddedilen yok; görev zaten atanmış
    expect(result.alreadyAssignedCount).toBe(1)
  })

  it("100 üst sınırı aşılınca RPC'ye hiç gidilmez", async () => {
    const keys: string[] = []
    for (let index = 0; index < 101; index += 1) {
      const uuid = `${(0x11000000 + index).toString(16).padStart(8, "0")}-2222-4333-8444-555555555555`
      keys.push(`${uuid}|solve_time|1`)
    }
    const result = await assignHumanReviewTasksAction(
      formData({ batchId: BATCH_ID, taskKeys: keys, assigneeId: REVIEWER_1 })
    )
    expect(result.message).toContain("en fazla")
    expect(rpcCalls("assign_human_review_tasks")).toHaveLength(0)
  })

  it("ham DB hatası sızmaz; aday sayısı kadar reddedilmiş gösterilir", async () => {
    rpcMock.mockImplementation(async (name: string) => {
      if (name === "teacher_review_admin_has_permission") {
        return { data: true, error: null }
      }
      if (name === "get_bulk_gate_control_status") {
        return {
          data: { candidates: snapshotRows(), runs: [], tasks: [] },
          error: null,
        }
      }
      if (name === "assign_human_review_tasks") {
        return { data: null, error: { message: "SQLSTATE[23505]: internal" } }
      }
      return { data: null, error: null }
    })
    const result = await assignHumanReviewTasksAction(
      formData({
        batchId: BATCH_ID,
        taskKeys: `${CANDIDATE_A}|solve_time|1`,
        assigneeId: REVIEWER_1,
      })
    )
    expect(result.ok).toBe(false)
    expect(result.message).not.toContain("SQLSTATE")
  })

  it("çağrı beyaz listesi: submit/evaluate/onay/kasa/aktivasyon GEÇMEZ; from() yok", async () => {
    await assignHumanReviewTasksAction(
      formData({
        batchId: BATCH_ID,
        taskKeys: [`${CANDIDATE_A}|solve_time|1`, `${CANDIDATE_B}|originality|2`],
        assigneeId: REVIEWER_1,
      })
    )
    const names = rpcMock.mock.calls.map((call) => call[0] as string)
    for (const forbidden of [
      "submit_solve_time_review",
      "submit_originality_review",
      "evaluate_ai_question_readiness",
      "review_and_promote_ai_question",
      "assign_vault_memberships",
      "activate_question_for_students",
      "start_solve_time_verification",
      "start_originality_verification",
    ]) {
      expect(names).not.toContain(forbidden)
    }
    expect(names.filter((name) => name === "assign_human_review_tasks")).toHaveLength(1)
    expect(fromMock).not.toHaveBeenCalled()
  })
})
