// @vitest-environment node
/**
 * AK-12 P8 — Yarışma yönetim paneli okuyucu/mapper testleri (202 RPC'leri).
 *
 * - Permission kapısı fail-closed (error/false → yetki YOK).
 * - Allowlist mapper: eksik/çarpık alanlar null/güvenli varsayılana düşer;
 *   ham RPC nesnesinden bilinmeyen anahtar DTO'ya sızmaz.
 * - iptal hata ayrıştırması: "Yalnızca ..." DB mesajı not_cancellable'a
 *   eşlenir, ham metin taşınmaz.
 */

import { beforeEach, describe, expect, it, vi } from "vitest"

const createClientMock = vi.hoisted(() => vi.fn())

vi.mock("@/lib/supabase/server", () => ({
  createClient: createClientMock,
}))

import {
  getYarismaErrorMessage,
  hasYarismaManagePermission,
  hasYarismalarPermission,
  iptalYarisma,
  mapYarismaDetay,
  mapYarismaListesi,
  mapYarismaSatiri,
  YARISMA_ERROR_KEYS,
} from "./yarismalar"

const ID = "7a100000-0000-4000-8000-000000000001"

const rpcMock = vi.hoisted(() => vi.fn())

beforeEach(() => {
  rpcMock.mockReset()
  createClientMock.mockResolvedValue({
    rpc: rpcMock,
  })
})

describe("izin kapıları", () => {
  it("data true değilse veya hata varsa yetki YOK", async () => {
    rpcMock.mockResolvedValue({ data: true, error: null })
    await expect(hasYarismalarPermission()).resolves.toBe(true)

    rpcMock.mockResolvedValue({ data: false, error: null })
    await expect(hasYarismalarPermission()).resolves.toBe(false)

    rpcMock.mockResolvedValue({ data: true, error: { message: "x" } })
    await expect(hasYarismaManagePermission()).resolves.toBe(false)
  })

  it("doğru izin kodları sorulur", async () => {
    rpcMock.mockResolvedValue({ data: true, error: null })
    await hasYarismalarPermission()
    await hasYarismaManagePermission()
    expect(rpcMock.mock.calls.map((c) => c[1].p_permission_code)).toEqual([
      "competitions.view",
      "competitions.manage",
    ])
  })
})

describe("mapYarismaSatiri / mapYarismaListesi", () => {
  it("geçerli satır eşlenir", () => {
    const satir = mapYarismaSatiri({
      id: ID,
      competition_code: "C-1",
      competition_type: "one_vs_one",
      grade_level: 5,
      subject_id: "s1",
      subject_name: "Matematik",
      status: "ready",
      question_count: 5,
      current_question_order: null,
      winner_user_id: null,
      server_started_at: "2026-12-01T10:00:00Z",
      server_completed_at: null,
      created_at: "2026-12-01T09:00:00Z",
      player_count: 2,
    })
    expect(satir).not.toBeNull()
    expect(satir?.id).toBe(ID)
    expect(satir?.code).toBe("C-1")
    expect(satir?.playerCount).toBe(2)
  })

  it("id yoksa satır düşer; çarpık sayılar güvenli varsayılana döner", () => {
    expect(mapYarismaSatiri({ competition_code: "X" })).toBeNull()
    const satir = mapYarismaSatiri({ id: ID, player_count: "2", grade_level: "5" })
    expect(satir?.playerCount).toBe(0)
    expect(satir?.gradeLevel).toBeNull()
  })

  it("liste null/garbage girdide boş küme döner", () => {
    expect(mapYarismaListesi(null)).toEqual({ rows: [], total: 0 })
    expect(mapYarismaListesi({ rows: "x", total: -5 })).toEqual({ rows: [], total: 0 })
  })
})

describe("mapYarismaDetay", () => {
  it("can_cancel yalnız true ise true; dizi olmayan listeler boş kalır", () => {
    const detay = mapYarismaDetay({
      id: ID,
      competition_code: "C-2",
      status: "ready",
      can_cancel: "yes",
      players: [{ user_id: "u1", total_points: 40 }],
      questions: null,
    })
    expect(detay?.canCancel).toBe(false)
    expect(detay?.players[0]?.totalPoints).toBe(40)
    expect(detay?.questions).toEqual([])
  })

  it("id yoksa null", () => {
    expect(mapYarismaDetay({ status: "ready" })).toBeNull()
  })
})

describe("getYarismaErrorMessage", () => {
  it("yalnız bilinen anahtarlar mesaj döner", () => {
    expect(getYarismaErrorMessage(YARISMA_ERROR_KEYS.notCancellable)).toContain(
      "iptal edilebilir durumda değil"
    )
    expect(getYarismaErrorMessage("<script>")).toBeNull()
    expect(getYarismaErrorMessage(undefined)).toBeNull()
  })
})

describe("iptalYarisma hata ayrıştırması", () => {
  it("DB 'Yalnızca başlamamış' hatası not_cancellable'a eşlenir", async () => {
    rpcMock.mockResolvedValue({
      data: null,
      error: {
        message:
          "Yalnızca başlamamış yarışmalar iptal edilebilir (mevcut durum: active).",
      },
    })
    expect(await iptalYarisma(ID, null)).toEqual({ ok: false, reason: "not_cancellable" })
  })

  it("bilinmeyen hata generic 'error'a düşer; ham metin taşınmaz", async () => {
    rpcMock.mockResolvedValue({ data: null, error: { message: "connection reset internal" } })
    const sonuc = await iptalYarisma(ID, null)
    expect(sonuc).toEqual({ ok: false, reason: "error" })
  })

  it("ok:true başarısı iletilir", async () => {
    rpcMock.mockResolvedValue({ data: { ok: true }, error: null })
    expect(await iptalYarisma(ID, "test")).toEqual({ ok: true })
  })
})
