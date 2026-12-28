// @vitest-environment node
/**
 * AK-BULK-DUZELTME-01 — Toplu düzeltme gönderimi güvenlik sözleşmesi.
 *
 * Kanıtlanan sözleşmeler (fail-closed):
 * - Not yoksa/çok kısaysa veya gönderim anahtarı geçersizse RPC HİÇ çağrılmaz.
 * - Oturum/yetki yoksa kayıt RPC'si çağrılmaz.
 * - Kapsam sunucuda yeniden türetilir; pakette görünmeyen aday kaydedilmez.
 * - Gönderim metni aday kodu + denetim gerekçesini taşır.
 * - Açık görev varsa İKİNCİ GÖREV AÇILMAZ: already / repeat_of_submission /
 *   dispatched / answered → "mevcut görevden devam", CEO yönlendirmesi yenilenmez.
 * - CEO görev kimliği YALNIZ gerçek yönlendirmede yazılır; readiness
 *   geçmezse istek `recorded` kalır ve gerçek gerekçesi işlenir.
 * - Ham DB hatası kullanıcıya taşınmaz; iş sırası deterministiktir.
 *
 * Not: düzeltme kuyruğu sözleşmesi (tek açık istek, turlar) 173 RPC'lerindedir;
 * bu dosya yalnız toplu bağlantı katmanını sınar.
 */

import { beforeEach, describe, expect, it, vi } from "vitest"

const rpcMock = vi.hoisted(() => vi.fn())
const getUserMock = vi.hoisted(() => vi.fn())
const createClientMock = vi.hoisted(() => vi.fn())
const revalidateMock = vi.hoisted(() => vi.fn())
const fromMock = vi.hoisted(() => vi.fn())
const hasPermissionMock = vi.hoisted(() => vi.fn())
const readinessMock = vi.hoisted(() => vi.fn())
const dispatchMock = vi.hoisted(() => vi.fn())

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
vi.mock("@/lib/admin/ceo", () => ({
  checkCeoCardRoutingReadiness: readinessMock,
  dispatchCorrectionViaCeoCard: dispatchMock,
}))

import { bulkSendToCorrectionAction } from "./bulk-duzeltme-actions"

const BATCH_ID = "4723d8fa-20b5-469d-a50b-344033d6b16a"
const CARD_ID = "9f9f9f9f-2222-4333-8444-555555555555"
const ID_A = "11111111-2222-4333-8444-555555555555"
const ID_B = "22222222-2222-4333-8444-555555555555"
const ID_C = "33333333-2222-4333-8444-555555555555"
const FOREIGN_ID = "44444444-2222-4333-8444-555555555555"
const REQ_ID = "abcdefab-2222-4333-8444-555555555555"
const KEY = "toplu-test-anahtari-1"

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
      staging_question_id: ID_A,
      candidate_position: 1,
      client_question_id: "SORU-A",
      group: "needs_fix",
      readiness: {
        status: "human_review_required",
        score: 0.5,
        blockers: ["question_quality_not_passed"],
      },
      gates: {},
    },
    {
      staging_question_id: ID_B,
      candidate_position: 2,
      client_question_id: "SORU-B",
      group: "needs_fix",
      readiness: {
        status: "human_review_required",
        score: 0.4,
        blockers: ["answer_verification_not_passed"],
      },
      gates: {},
    },
    {
      staging_question_id: ID_C,
      candidate_position: 3,
      client_question_id: "SORU-C",
      group: "technical_error",
      readiness: { status: "error", score: null, blockers: [] },
      gates: {
        answer: { status: "failed", human_decision: null, score: null, model: null, human_review_required: false },
      },
    },
  ]
}

function recordResponse(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      ok: true,
      already: false,
      repeat_of_submission: false,
      request_id: REQ_ID,
      status: "recorded",
      content_version: "v1",
      note: "not",
      generation_request_id: null,
      ceo_card_ref: `${CARD_ID}|ALT-13`,
      ...overrides,
    },
    error: null,
  }
}

let recordCallCount = 0

function defaultRpcRouter() {
  recordCallCount = 0
  rpcMock.mockImplementation(async (name: string) => {
    if (name === "teacher_review_admin_has_permission") {
      return { data: true, error: null }
    }
    if (name === "get_bulk_gate_control_status") {
      return { data: { candidates: snapshotRows(), runs: [], tasks: [] }, error: null }
    }
    if (name === "admin_record_candidate_correction_request") {
      recordCallCount += 1
      return recordResponse({
        request_id: `${REQ_ID.slice(0, 18)}${String(recordCallCount).padStart(2, "0")}`,
      })
    }
    if (name === "admin_update_candidate_correction_dispatch") {
      return { data: true, error: null }
    }
    return { data: null, error: { message: `beklenmeyen RPC: ${name}` } }
  })
  readinessMock.mockReset()
  readinessMock.mockResolvedValue({ ready: true, cardStatus: "in_progress", agentStatus: "online", reason: null })
  dispatchMock.mockReset()
  dispatchMock.mockResolvedValue({ ok: true, taskId: "task-1", taskKey: "ALT-65" })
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

const girdi = (ids: string[], note = "Çeldirici doğrulanabilir bilgi hatası içeriyor.") =>
  formData({ batchId: BATCH_ID, note, submissionKey: KEY, candidateIds: ids })

describe("bulkSendToCorrectionAction — girdi ve yeti (fail-closed)", () => {
  it("not çok kısaysa kayıt RPC'si HİÇ çağrılmaz", async () => {
    const result = await bulkSendToCorrectionAction(girdi([ID_A], "kısa"))
    expect(result.ok).toBe(false)
    expect(rpcCalls("admin_record_candidate_correction_request")).toHaveLength(0)
  })

  it("geçersiz gönderim anahtarında kayıt RPC'si HİÇ çağrılmaz", async () => {
    const result = await bulkSendToCorrectionAction(
      formData({
        batchId: BATCH_ID,
        note: "Geçerli uzunlukta not.",
        submissionKey: "geçersiz anahtar!!",
        candidateIds: [ID_A],
      })
    )
    expect(result.ok).toBe(false)
    expect(rpcCalls("admin_record_candidate_correction_request")).toHaveLength(0)
  })

  it("oturum yoksa hiçbir RPC çağrılmaz", async () => {
    getUserMock.mockResolvedValue({ data: { user: null } })
    const result = await bulkSendToCorrectionAction(girdi([ID_A]))
    expect(result.ok).toBe(false)
    expect(rpcMock).not.toHaveBeenCalled()
  })

  it("173 yetki çifti yoksa kayıt yapılmaz", async () => {
    rpcMock.mockImplementation(async (name: string) => {
      if (name === "teacher_review_admin_has_permission") return { data: false, error: null }
      return { data: null, error: { message: "beklenmeyen" } }
    })
    const result = await bulkSendToCorrectionAction(girdi([ID_A]))
    expect(result.ok).toBe(false)
    expect(rpcCalls("admin_record_candidate_correction_request")).toHaveLength(0)
  })
})

describe("bulkSendToCorrectionAction — gönderim metni ve kapsam", () => {
  it("not, aday kodu ve denetim gerekçesini taşır", async () => {
    await bulkSendToCorrectionAction(girdi([ID_A]))
    const kayit = rpcCalls("admin_record_candidate_correction_request")
    expect(kayit).toHaveLength(1)
    const note = String(kayit[0]!.p_note)
    expect(note).toContain("Aday kodu: SORU-A")
    expect(note).toContain("Denetim gerekçesi:")
    expect(note).toContain("Soru kalitesi kapısı geçmedi")
  })

  it("pakette görünmeyen aday kaydedilmez, kapsam_disi raporlanır", async () => {
    const result = await bulkSendToCorrectionAction(girdi([FOREIGN_ID, ID_A]))
    const kayit = rpcCalls("admin_record_candidate_correction_request").map(
      (c) => c.p_staging_question_id
    )
    expect(kayit).toEqual([ID_A])
    expect(result.satirlar.find((s) => s.stagingQuestionId === FOREIGN_ID)!.durum).toBe(
      "kapsam_disi"
    )
    expect(result.ok).toBe(false)
  })

  it("iş sırası deterministik; tekrarlanan UUID tek kayıt", async () => {
    const result = await bulkSendToCorrectionAction(girdi([ID_B, ID_A, ID_A]))
    const kayit = rpcCalls("admin_record_candidate_correction_request").map(
      (c) => c.p_staging_question_id
    )
    expect(kayit).toEqual([ID_A, ID_B])
    expect(result.ozet.toplam).toBe(2)
  })
})

describe("bulkSendToCorrectionAction — tek açık görev idempotansı", () => {
  it("açık görevi olan adayda ikinci görev açılmaz: mevcut görevden devam", async () => {
    rpcMock.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === "teacher_review_admin_has_permission") return { data: true, error: null }
      if (name === "get_bulk_gate_control_status") {
        return { data: { candidates: snapshotRows(), runs: [], tasks: [] }, error: null }
      }
      if (name === "admin_record_candidate_correction_request") {
        if (args.p_staging_question_id === ID_B) {
          return recordResponse({ already: true, status: "recorded" })
        }
        return recordResponse()
      }
      if (name === "admin_update_candidate_correction_dispatch") return { data: true, error: null }
      return { data: null, error: { message: "beklenmeyen" } }
    })
    const result = await bulkSendToCorrectionAction(girdi([ID_A, ID_B]))
    const satirB = result.satirlar.find((s) => s.stagingQuestionId === ID_B)!
    expect(satirB.durum).toBe("mevcut_gorevden_devam")
    // Yönlendirme yalnız A için denendi (B'nin mevcut görevi yenilenmedi)
    expect(dispatchMock).toHaveBeenCalledTimes(1)
    expect(result.ozet.gonderilen).toBe(1)
    expect(result.ozet.mevcut).toBe(1)
  })

  it("aynı anahtarla ikinci tık: repeat_of_submission → mevcut, görev yeniden açılmaz", async () => {
    const first = await bulkSendToCorrectionAction(girdi([ID_A]))
    expect(first.ozet.gonderilen).toBe(1)
    rpcMock.mockImplementation(async (name: string) => {
      if (name === "teacher_review_admin_has_permission") return { data: true, error: null }
      if (name === "get_bulk_gate_control_status") {
        return { data: { candidates: snapshotRows(), runs: [], tasks: [] }, error: null }
      }
      if (name === "admin_record_candidate_correction_request") {
        return recordResponse({ repeat_of_submission: true, status: "dispatched" })
      }
      return { data: null, error: { message: "beklenmeyen" } }
    })
    const second = await bulkSendToCorrectionAction(girdi([ID_A]))
    expect(second.ozet.gonderilen).toBe(0)
    expect(second.ozet.mevcut).toBe(1)
    expect(dispatchMock).toHaveBeenCalledTimes(1) // yalnız ilk koşuda
  })

  it("CEO readiness geçmezse istek kayıtlı kalır; görev kimliği UYDURULMAZ", async () => {
    readinessMock.mockResolvedValue({ ready: false, cardStatus: "backlog", agentStatus: null, reason: "CEO kartı durumu: backlog" })
    const result = await bulkSendToCorrectionAction(girdi([ID_A]))
    expect(dispatchMock).not.toHaveBeenCalled()
    const satir = result.satirlar[0]!
    expect(satir.durum).toBe("kayitli_beklemede")
    expect(satir.gorev).toBeNull()
    const dispatchUpdate = rpcCalls("admin_update_candidate_correction_dispatch")
    expect(dispatchUpdate[0]).toMatchObject({ p_status: "recorded" })
    expect(String(dispatchUpdate[0]!.p_reason)).toContain("backlog")
  })

  it("gerçek yönlendirmede görev etiketi yazılır ve dispatch kaydı 'dispatched' olur", async () => {
    const result = await bulkSendToCorrectionAction(girdi([ID_A]))
    const satir = result.satirlar[0]!
    expect(satir.durum).toBe("gonderildi")
    expect(satir.gorev).toBe("ALT-65")
    expect(rpcCalls("admin_update_candidate_correction_dispatch")[0]).toMatchObject({
      p_status: "dispatched",
    })
  })

  it("kayıt RPC hatasında ham DB mesajı kullanıcıya taşınmaz", async () => {
    rpcMock.mockImplementation(async (name: string) => {
      if (name === "teacher_review_admin_has_permission") return { data: true, error: null }
      if (name === "get_bulk_gate_control_status") {
        return { data: { candidates: snapshotRows(), runs: [], tasks: [] }, error: null }
      }
      if (name === "admin_record_candidate_correction_request") {
        return { data: null, error: { message: "column violation detail xyz" } }
      }
      return { data: null, error: { message: "beklenmeyen" } }
    })
    const result = await bulkSendToCorrectionAction(girdi([ID_A]))
    expect(result.ozet.basarisiz).toBe(1)
    expect(result.satirlar[0]!.message).not.toContain("xyz")
  })

  it("karar/onay/kasa RPC'leri ve doğrudan tablo erişimi HİÇ çağrılmaz", async () => {
    await bulkSendToCorrectionAction(girdi([ID_A, ID_B, ID_C]))
    const names = rpcMock.mock.calls.map((call) => String(call[0]))
    for (const forbidden of [
      "review_and_promote_ai_question",
      "place_question_in_weekly_vault",
      "activate_question_for_students",
      "start_bulk_gate_control",
    ]) {
      expect(names).not.toContain(forbidden)
    }
    expect(fromMock).not.toHaveBeenCalled()
  })

  it("yalnız admin rotaları yeniden doğrulanır", async () => {
    await bulkSendToCorrectionAction(girdi([ID_A]))
    const paths = revalidateMock.mock.calls.map((call) => String(call[0]))
    expect(paths.length).toBeGreaterThan(0)
    for (const path of paths) expect(path.startsWith("/admin/")).toBe(true)
  })
})
