/**
 * /admin/uretim-talepleri liste sayfası testleri (AK-17).
 *
 * Bu sayfa ölü menü/detay bağlantılarını çözmek için açıldı. Testler:
 * - oturum yok → /login; RPC yetkisiz → /dashboard (fail-closed)
 * - hata durumunda güvenli metin, ham hata sızması yok
 * - boş kümede dürüst boş durum
 * - dolu kümede Türkçe durum/üretici/dağıtım etiketleri + detay bağlantısı
 * - ham enum görünür metin olarak değil, etiketle gösterilir
 */

import { beforeEach, describe, expect, it, vi } from "vitest"

const getUserMock = vi.hoisted(() => vi.fn())
const createClientMock = vi.hoisted(() => vi.fn())
const redirectMock = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`)
  }),
)
const listUretimTalepleriMock = vi.hoisted(() => vi.fn())

vi.mock("next/navigation", () => ({
  redirect: (url: string) => redirectMock(url),
}))

vi.mock("@/lib/supabase/server", () => ({
  createClient: createClientMock,
}))

vi.mock("@/lib/admin/uretim-talepleri", () => ({
  listUretimTalepleri: listUretimTalepleriMock,
}))

function rowFixture(over: Record<string, unknown> = {}) {
  return {
    requestId: "r-1",
    requestStatus: "approved",
    requestedQuantity: 100,
    generatedCount: 80,
    producerType: "internal_ai",
    dispatchMode: "external_batch",
    dispatchId: "d-1",
    dispatchStatus: "completed",
    dispatchRequested: 80,
    dispatchInserted: 70,
    dispatchInvalid: 5,
    dispatchDuplicate: 5,
    aiJobId: null,
    aiJobStatus: null,
    aiJobAttempts: null,
    aiJobErrorCode: null,
    batchId: null,
    batchCount: null,
    lastErrorMessage: null,
    createdAt: "2026-12-28T10:00:00Z",
    updatedAt: null,
    ...over,
  }
}

beforeEach(() => {
  getUserMock.mockReset()
  createClientMock.mockReset()
  redirectMock.mockClear()
  listUretimTalepleriMock.mockReset()

  getUserMock.mockResolvedValue({
    data: { user: { id: "99999999-8888-4000-8000-000000000901" } },
  })
  createClientMock.mockImplementation(async () => ({
    auth: { getUser: getUserMock },
  }))
  listUretimTalepleriMock.mockResolvedValue({ ok: true, rows: [] })
})

async function renderHtml() {
  const mod = await import("./page")
  const result = await mod.default()
  const { renderToString } = await import("react-dom/server")
  return renderToString(result)
}

describe("UretimTalepleriListePage — kapılar", () => {
  it("oturum yoksa /login", async () => {
    getUserMock.mockResolvedValue({ data: { user: null } })
    await expect(renderHtml()).rejects.toThrow("REDIRECT:/login")
    expect(listUretimTalepleriMock).not.toHaveBeenCalled()
  })

  it("RPC yetkisiz dönerse /dashboard (fail-closed)", async () => {
    listUretimTalepleriMock.mockResolvedValue({
      ok: false,
      reason: "unauthorized",
    })
    await expect(renderHtml()).rejects.toThrow("REDIRECT:/dashboard")
  })

  it("RPC genel hata → güvenli hata metni, ham metin yok", async () => {
    listUretimTalepleriMock.mockResolvedValue({ ok: false, reason: "error" })
    const html = await renderHtml()
    expect(html).toContain("okunamadı")
    expect(html).not.toContain("connection")
  })
})

describe("UretimTalepleriListePage — liste görünümü", () => {
  it("boş kümede dürüst boş durum", async () => {
    const html = await renderHtml()
    expect(html).toContain("Henüz üretim talebi yok")
  })

  it("dolu listede Türkçe etiketler ve detay bağlantısı", async () => {
    listUretimTalepleriMock.mockResolvedValue({
      ok: true,
      rows: [rowFixture()],
    })

    const html = await renderHtml()
    expect(html).toContain("Onaylandı")
    expect(html).not.toContain(">approved<")
    expect(html).toContain("Dahili AI üretici")
    expect(html).toContain("Harici üretim")
    expect(html).toContain('href="/admin/uretim-talepleri/r-1"')
  })

  it("bilinmeyen durum ham kalır — sahte etiket üretilmez", async () => {
    listUretimTalepleriMock.mockResolvedValue({
      ok: true,
      rows: [rowFixture({ requestStatus: "quantom_mode" })],
    })

    const html = await renderHtml()
    expect(html).toContain("quantom_mode")
  })

  it("yalnız default export", async () => {
    const mod = await import("./page")
    expect(Object.keys(mod)).toEqual(["default"])
  })
})
