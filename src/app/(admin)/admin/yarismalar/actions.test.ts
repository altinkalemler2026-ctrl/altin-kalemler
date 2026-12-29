// @vitest-environment node
/**
 * AK-12 P8 — Yarışma iptal action testleri.
 *
 * - Geçersiz UUID RPC'ye gitmeden reddedilir (flash: kimlik).
 * - Oturum yoksa /login; competitions.manage yoksa flash: izin ve
 *   admin_yarisma_iptal ASLA çağrılmaz.
 * - DB "artık iptal edilemez" durumu flash anahtarına (durum) eşlenir;
 *   ham DB mesajı URL'e sızmaz.
 * - Başarı: yalnız izinli argümanlar RPC'ye gider, ok flash'i verilir.
 */

import { beforeEach, expect, it, vi } from "vitest"

const getUserMock = vi.hoisted(() => vi.fn())
const rpcMock = vi.hoisted(() => vi.fn())
const createClientMock = vi.hoisted(() => vi.fn())
const revalidateMock = vi.hoisted(() => vi.fn())
const redirectMock = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`)
  })
)

vi.mock("@/lib/supabase/server", () => ({
  createClient: createClientMock,
}))

vi.mock("next/navigation", () => ({
  redirect: redirectMock,
}))

vi.mock("next/cache", () => ({
  revalidatePath: revalidateMock,
}))

import { iptalYarismaAction } from "./actions"

const ID = "7a100000-0000-4000-8000-000000000001"

function form(fields: Record<string, string>): FormData {
  const data = new FormData()
  for (const [key, value] of Object.entries(fields)) data.set(key, value)
  return data
}

function lastRedirect(): string {
  const call = redirectMock.mock.calls.at(-1)
  expect(call).toBeDefined()
  return String(call![0])
}

function flashError(url: string): string | null {
  const q = new URLSearchParams(url.split("?")[1] ?? "")
  return q.get("error")
}

async function runAction(fields: Record<string, string>): Promise<void> {
  try {
    await iptalYarismaAction(form(fields))
  } catch (err) {
    if (!String((err as Error).message).startsWith("NEXT_REDIRECT:")) throw err
  }
}

beforeEach(() => {
  getUserMock.mockReset()
  rpcMock.mockReset()
  revalidateMock.mockReset()
  redirectMock.mockClear()
  getUserMock.mockResolvedValue({ data: { user: { id: "u-1" } } })
  // Varsayılan: permission true, iptal başarılı
  rpcMock.mockImplementation(async (name: string) => {
    if (name === "teacher_review_admin_has_permission") return { data: true, error: null }
    if (name === "admin_yarisma_iptal") return { data: { ok: true }, error: null }
    return { data: null, error: null }
  })
  createClientMock.mockResolvedValue({
    auth: { getUser: getUserMock },
    rpc: rpcMock,
  })
})

it("geçersiz UUID RPC'ye gitmeden reddedilir", async () => {
  await runAction({ competition_id: "not-a-uuid" })
  expect(lastRedirect()).toContain("/admin/yarismalar?")
  expect(flashError(lastRedirect())).toBe("kimlik")
  expect(rpcMock).not.toHaveBeenCalled()
})

it("oturum yoksa /login", async () => {
  getUserMock.mockResolvedValue({ data: { user: null } })
  await runAction({ competition_id: ID })
  expect(lastRedirect()).toBe("/login")
  expect(rpcMock).not.toHaveBeenCalled()
})

it("competitions.manage yoksa iptal RPC'si çağrılmaz, izin flash'i verilir", async () => {
  rpcMock.mockImplementation(async (name: string) =>
    name === "teacher_review_admin_has_permission"
      ? { data: false, error: null }
      : { data: null, error: null }
  )
  await runAction({ competition_id: ID })
  expect(flashError(lastRedirect())).toBe("izin")
  expect(
    rpcMock.mock.calls.some((c) => c[0] === "admin_yarisma_iptal")
  ).toBe(false)
})

it("DB 'yalnızca başlamamış' hatası durum flash'ine eşlenir; ham mesaj sızmaz", async () => {
  rpcMock.mockImplementation(async (name: string) => {
    if (name === "teacher_review_admin_has_permission") return { data: true, error: null }
    return {
      data: null,
      error: { message: "Yalnızca başlamamış yarışmalar iptal edilebilir (mevcut durum: active)." },
    }
  })
  await runAction({ competition_id: ID, reason: "  erken iptal  " })
  const url = lastRedirect()
  expect(flashError(url)).toBe("durum")
  expect(url).not.toContain("Yalnızca")
})

it("başarılı iptal: izinli argümanlar gider, ok flash'i ve revalidate olur", async () => {
  await runAction({ competition_id: ID, reason: "bakım" })
  const iptalCall = rpcMock.mock.calls.find((c) => c[0] === "admin_yarisma_iptal")
  expect(iptalCall).toBeDefined()
  expect(iptalCall![1]).toEqual({ p_competition_id: ID, p_reason: "bakım" })
  const url = lastRedirect()
  expect(new URLSearchParams(url.split("?")[1] ?? "").get("ok")).toBe("iptal")
  expect(revalidateMock).toHaveBeenCalledWith("/admin/yarismalar")
  expect(revalidateMock).toHaveBeenCalledWith(`/admin/yarismalar/${ID}`)
})
