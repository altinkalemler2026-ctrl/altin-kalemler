// @vitest-environment node
/**
 * AK-BULK-KASA-01 — Toplu haftalık kasa aktarımı güvenlik sözleşmesi.
 *
 * Kanıtlanan sözleşmeler (fail-closed):
 * - Önizleme HİÇBİR yazıcı RPC'ye gitmez (yerleşim/aktivasyon çağrısı yok).
 * - Oturum/yetki yoksa hedef RPC'si dahil hiçbir RPC çağrılmaz.
 * - Kapsam sunucuda `get_bulk_gate_control_status` ile yeniden türetilir;
 *   pakette görünmeyen aday kapsam_disi olur, hedefi bile çözülmez.
 * - Nihai onaysız / alt konusu belirsiz / engelli aday yazıcıya gitmez ve
 *   gerekçesiyle bekleyen satır olarak raporlanır.
 * - Her soru KENDİ hedef kasasına yerleşir (p_vault_id hedefin kasa_id'si).
 * - İKİNCİ ÇALIŞTIRMA: yerleşim 'already' döner → sayılar sabit, artış yok.
 * - Pasif soru önce 040 hazırlık + aktivasyon; hazırlık geçmezse yerleşim
 *   denenmez.
 * - Ham DB hatası kullanıcıya taşınmaz; tekrarlanan UUID tek satır üretir.
 *
 * Not: hedef çözümme ve yerleşim kapılarının kendisi 178/171 RPC'lerindedir;
 * bu dosya yalnız toplu bağlantı katmanını sınar.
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

import {
  executeBulkKasaTransferAction,
  previewBulkKasaTransferAction,
} from "./bulk-kasa-aktarim-actions"

const BATCH_ID = "4723d8fa-20b5-469d-a50b-344033d6b16a"
const VAULT_ASK = "66666666-2222-4333-8444-555555555555"
const VAULT_BASK = "77777777-2222-4333-8444-555555555555"
const SUBTOPIC_ID = "88888888-2222-4333-8444-555555555555"
const QUESTION_1 = "99999999-2222-4333-8444-555555555555"
const QUESTION_2 = "aaaaaaaa-2222-4333-8444-555555555555"
const ALT_1 = "bbbbbbbb-2222-4333-8444-555555555555"
const ALT_2 = "cccccccc-2222-4333-8444-555555555555"

const READY_ID = "11111111-2222-4333-8444-555555555555" // yerlesebilir, aktif soru → KASA-A
const PASSIVE_ID = "22222222-2222-4333-8444-555555555555" // soru_pasif → KASA-B (aktivasyon gerekir)
const AMBIG_ID = "33333333-2222-4333-8444-555555555555" // alt konu belirsiz → bekler
const ONAYSIZ_ID = "44444444-2222-4333-8444-555555555555" // onay bekliyor → bekler
const ALREADY_ID = "55555555-2222-4333-8444-555555555555" // zaten yerleşik
const FOREIGN_ID = "64444444-2222-4333-8444-555555555555" // pakette yok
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
  return [
    { staging_question_id: READY_ID, candidate_position: 1, client_question_id: "SORU-1", group: "ready_for_approval" },
    { staging_question_id: PASSIVE_ID, candidate_position: 2, client_question_id: "SORU-2", group: "ready_for_approval" },
    { staging_question_id: AMBIG_ID, candidate_position: 3, client_question_id: "SORU-3", group: "ready_for_approval" },
    { staging_question_id: ONAYSIZ_ID, candidate_position: 4, client_question_id: "SORU-4", group: "waiting" },
    { staging_question_id: ALREADY_ID, candidate_position: 5, client_question_id: "SORU-5", group: "ready_for_approval" },
  ]
}

/** 178 ham jsonb çıktısı — kabul testinin iki farklı hedef kasasıyla. */
function hedef(stagingId: string): Record<string, unknown> | null {
  switch (stagingId) {
    case READY_ID:
      return {
        durum: "yerlesebilir",
        staging_id: READY_ID,
        aday_kodu: "SORU-1",
        kasa_id: VAULT_ASK,
        kasa_kodu: "KASA-9.1.1-kolay-01",
        alt_konu_id: SUBTOPIC_ID,
        alt_konu_adi: "Çarpanlar ve Katlar",
        alt_konu_belirsiz: false,
        soru_id: QUESTION_1,
        soru_kodu: "SRT-0001",
        soru_onayli: true,
        soru_aktif: true,
      }
    case PASSIVE_ID:
      return {
        durum: "soru_pasif",
        staging_id: PASSIVE_ID,
        aday_kodu: "SORU-2",
        kasa_id: VAULT_BASK,
        kasa_kodu: "KASA-9.1.2-orta-02",
        alt_konu_id: SUBTOPIC_ID,
        alt_konu_belirsiz: false,
        soru_id: QUESTION_2,
        soru_kodu: "SRT-0002",
        soru_onayli: true,
        soru_aktif: false,
      }
    case AMBIG_ID:
      return {
        durum: "yerlesebilir",
        staging_id: AMBIG_ID,
        aday_kodu: "SORU-3",
        kasa_id: VAULT_ASK,
        kasa_kodu: "KASA-9.1.1-kolay-01",
        alt_konu_id: null,
        alt_konu_belirsiz: true,
        alt_konu_secenekleri: [
          { id: ALT_1, ad: "Seçenek Bir", ilk_hafta: 1 },
          { id: ALT_2, ad: "Seçenek İki", ilk_hafta: 2 },
        ],
        soru_id: "dddddddd-2222-4333-8444-555555555555",
        soru_kodu: "SRT-0003",
        soru_onayli: true,
        soru_aktif: true,
      }
    case ONAYSIZ_ID:
      return {
        durum: "onay_bekliyor",
        staging_id: ONAYSIZ_ID,
        aday_kodu: "SORU-4",
        sebep_listesi: ["Nihai onay tamamlanmadı."],
      }
    case ALREADY_ID:
      return {
        durum: "zaten_yerlesik",
        staging_id: ALREADY_ID,
        aday_kodu: "SORU-5",
        kasa_id: VAULT_ASK,
        kasa_kodu: "KASA-9.1.1-kolay-01",
        soru_id: "eeeeeeee-2222-4333-8444-555555555555",
        soru_kodu: "SRT-0005",
        soru_onayli: true,
        soru_aktif: true,
        yerlesim_durumu: "aktif",
      }
    default:
      return null
  }
}

/** 171 yerleşim simülasyonu: soru başına TEK üyelik; tekrârda 'already'. */
let placedQuestions: Set<string>

function defaultRpcRouter() {
  placedQuestions = new Set()
  rpcMock.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === "teacher_review_admin_has_permission") {
      return { data: true, error: null }
    }
    if (name === "get_bulk_gate_control_status") {
      return { data: { candidates: snapshotRows(), runs: [], tasks: [] }, error: null }
    }
    if (name === "admin_candidate_vault_hedefi") {
      const row = hedef(String(args.p_staging_question_id))
      return row ? { data: row, error: null } : { data: null, error: { message: "hedef yok" } }
    }
    if (name === "check_question_activation_readiness") {
      return { data: { can_activate: true, blocking_reasons: [] }, error: null }
    }
    if (name === "activate_question_for_students") {
      return { data: { status: "activated" }, error: null }
    }
    if (name === "place_question_in_weekly_vault") {
      const key = String(args.p_question_id)
      if (placedQuestions.has(key)) return { data: { status: "already" }, error: null }
      placedQuestions.add(key)
      return { data: { status: "placed" }, error: null }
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

const tumSecim = {
  batchId: BATCH_ID,
  candidateIds: [READY_ID, PASSIVE_ID, AMBIG_ID, ONAYSIZ_ID, ALREADY_ID],
}

describe("previewBulkKasaTransferAction — yazmasız önizleme", () => {
  it("önizleme hiçbir yazıcı/aktivasyon RPC'sine gitmez", async () => {
    const result = await previewBulkKasaTransferAction(formData(tumSecim))
    expect(result.ok).toBe(true)
    const names = rpcMock.mock.calls.map((call) => String(call[0]))
    for (const forbidden of [
      "place_question_in_weekly_vault",
      "activate_question_for_students",
      "check_question_activation_readiness",
      "review_and_promote_ai_question",
    ]) {
      expect(names).not.toContain(forbidden)
    }
    expect(fromMock).not.toHaveBeenCalled()
  })

  it("sınıflandırma: 2 aktarılabilir + 2 bekleyen + 1 zaten yerleşik; hedef kasalar ayrı", async () => {
    const result = await previewBulkKasaTransferAction(formData(tumSecim))
    expect(result.ozet.aktarilabilir).toBe(2)
    expect(result.ozet.bekleyen).toBe(2)
    expect(result.ozet.zaten).toBe(1)
    const satir = (id: string) => result.satirlar.find((s) => s.stagingQuestionId === id)!
    expect(satir(READY_ID).durum).toBe("aktarilabilir")
    expect(satir(READY_ID).kasaKodu).toBe("KASA-9.1.1-kolay-01")
    expect(satir(PASSIVE_ID).durum).toBe("aktarilabilir")
    expect(satir(PASSIVE_ID).kasaKodu).toBe("KASA-9.1.2-orta-02")
    expect(satir(AMBIG_ID).durum).toBe("secur_bekliyor")
    expect(satir(AMBIG_ID).gerekce).toContain("alt konu")
    expect(satir(ONAYSIZ_ID).durum).toBe("onay_bekliyor")
    expect(satir(ONAYSIZ_ID).gerekce).toContain("onay")
    expect(satir(ALREADY_ID).durum).toBe("zaten_yerlesik")
  })

  it("oturum yoksa hiçbir RPC çağrılmaz", async () => {
    getUserMock.mockResolvedValue({ data: { user: null } })
    const result = await previewBulkKasaTransferAction(formData(tumSecim))
    expect(result.ok).toBe(false)
    expect(result.message).toContain("giriş yapmalısınız")
    expect(rpcMock).not.toHaveBeenCalled()
  })

  it("yazma yetkisi yoksa hedef RPC'si bile çağrılmaz", async () => {
    rpcMock.mockImplementation(async (name: string) => {
      if (name === "teacher_review_admin_has_permission") return { data: false, error: null }
      return { data: null, error: { message: "beklenmeyen" } }
    })
    const result = await previewBulkKasaTransferAction(formData(tumSecim))
    expect(result.message).toContain("ai.manage")
    expect(rpcCalls("admin_candidate_vault_hedefi")).toHaveLength(0)
  })
})

describe("executeBulkKasaTransferAction — yazma sözleşmesi", () => {
  it("yalnız aktarılabilir adaylar yerleşir; her soru KENDİ kasasına gider", async () => {
    const result = await executeBulkKasaTransferAction(formData(tumSecim))
    const yerlesim = rpcCalls("place_question_in_weekly_vault")
    expect(yerlesim).toHaveLength(2)
    expect(yerlesim[0]).toMatchObject({
      p_vault_id: VAULT_ASK,
      p_question_id: QUESTION_1,
      p_subtopic_id: SUBTOPIC_ID,
    })
    expect(yerlesim[1]).toMatchObject({
      p_vault_id: VAULT_BASK,
      p_question_id: QUESTION_2,
    })
    expect(result.ozet.yerlesen).toBe(2)
    expect(result.ozet.bekleyen).toBe(2)
    expect(result.ozet.zaten).toBe(1)
    expect(result.ok).toBe(true)
  })

  it("belirsiz/onaysız aday yazıcıya gitmez; gerekçeli bekler", async () => {
    const result = await executeBulkKasaTransferAction(
      formData({ batchId: BATCH_ID, candidateIds: [AMBIG_ID, ONAYSIZ_ID] })
    )
    expect(rpcCalls("place_question_in_weekly_vault")).toHaveLength(0)
    expect(rpcCalls("activate_question_for_students")).toHaveLength(0)
    expect(result.ozet.bekleyen).toBe(2)
    expect(result.ozet.yerlesen).toBe(0)
  })

  it("İKİNCİ ÇALIŞTIRMA sayıları değiştirmez: yerleşen 0, zaten 2 (artış yok)", async () => {
    const first = await executeBulkKasaTransferAction(formData(tumSecim))
    expect(first.ozet.yerlesen).toBe(2)
    const second = await executeBulkKasaTransferAction(formData(tumSecim))
    expect(second.ozet.yerlesen).toBe(0)
    expect(second.ozet.zaten).toBe(3) // 2 'already' + 1 zaten_yerlesik
    expect(second.ozet.bekleyen).toBe(2)
    expect(placedQuestions.size).toBe(2) // soru başına TEK yerleşim
  })

  it("pasif soru: yerleşimden önce 040 hazırlık + aktivasyon koşar", async () => {
    await executeBulkKasaTransferAction(formData({ batchId: BATCH_ID, candidateIds: [PASSIVE_ID] }))
    expect(rpcCalls("check_question_activation_readiness")).toHaveLength(1)
    expect(rpcCalls("activate_question_for_students")).toHaveLength(1)
    expect(rpcCalls("place_question_in_weekly_vault")).toHaveLength(1)
  })

  it("040 hazırlık geçmezse yerleşim denenmez; satır başarısız gerekçeli kalır", async () => {
    rpcMock.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === "teacher_review_admin_has_permission") return { data: true, error: null }
      if (name === "get_bulk_gate_control_status") {
        return { data: { candidates: snapshotRows(), runs: [], tasks: [] }, error: null }
      }
      if (name === "admin_candidate_vault_hedefi") {
        return { data: hedef(String(args.p_staging_question_id)), error: null }
      }
      if (name === "check_question_activation_readiness") {
        return {
          data: { can_activate: false, blocking_reasons: [{ message: "İnsan denetimi eksik." }] },
          error: null,
        }
      }
      return { data: null, error: { message: "beklenmeyen" } }
    })
    const result = await executeBulkKasaTransferAction(
      formData({ batchId: BATCH_ID, candidateIds: [PASSIVE_ID] })
    )
    expect(rpcCalls("place_question_in_weekly_vault")).toHaveLength(0)
    expect(result.ozet.basarisiz).toBe(1)
    expect(result.satirlar[0]!.gerekce).toContain("yayına hazır değil")
    expect(result.ok).toBe(false)
  })

  it("pakette görünmeyen aday kapsam_disi olur, hedefi çözülmez", async () => {
    const result = await executeBulkKasaTransferAction(
      formData({ batchId: BATCH_ID, candidateIds: [FOREIGN_ID, READY_ID] })
    )
    const satir = result.satirlar.find((s) => s.stagingQuestionId === FOREIGN_ID)!
    expect(satir.durum).toBe("kapsam_disi")
    const hedefler = rpcCalls("admin_candidate_vault_hedefi").map(
      (c) => c.p_staging_question_id
    )
    expect(hedefler).not.toContain(FOREIGN_ID)
    expect(result.ok).toBe(false)
  })

  it("tekrarlanan UUID tek satır; iş sırası aday konumuna göre deterministik", async () => {
    const result = await executeBulkKasaTransferAction(
      formData({ batchId: BATCH_ID, candidateIds: [PASSIVE_ID, READY_ID, READY_ID] })
    )
    expect(rpcCalls("place_question_in_weekly_vault")).toHaveLength(2)
    expect(result.satirlar.map((s) => s.candidatePosition)).toEqual([1, 2])
  })

  it("geçersiz UUID düşer; yalnız geçerli aday işlenir", async () => {
    const result = await executeBulkKasaTransferAction(
      formData({ batchId: BATCH_ID, candidateIds: [INVALID_ID, READY_ID] })
    )
    expect(result.ozet.toplam).toBe(1)
    expect(rpcCalls("place_question_in_weekly_vault")).toHaveLength(1)
  })

  it("100 aday limiti: aşımında hiçbir aday işlenmez", async () => {
    const ids = Array.from({ length: 101 }, (_, i) =>
      `55555555-0000-4000-8000-${String(i).padStart(12, "0")}`
    )
    const result = await executeBulkKasaTransferAction(
      formData({ batchId: BATCH_ID, candidateIds: ids })
    )
    expect(result.ok).toBe(false)
    expect(result.message).toContain("100")
    expect(rpcCalls("admin_candidate_vault_hedefi")).toHaveLength(0)
  })

  it("seçim boşsa işlem başlamaz", async () => {
    const result = await executeBulkKasaTransferAction(formData({ batchId: BATCH_ID }))
    expect(result.ok).toBe(false)
    expect(result.message).toContain("aday seçilmedi")
  })

  it("yalnız admin rotaları yeniden doğrulanır", async () => {
    await executeBulkKasaTransferAction(
      formData({ batchId: BATCH_ID, candidateIds: [READY_ID] })
    )
    const paths = revalidateMock.mock.calls.map((call) => String(call[0]))
    expect(paths.length).toBeGreaterThan(0)
    for (const path of paths) expect(path.startsWith("/admin/")).toBe(true)
  })
})
