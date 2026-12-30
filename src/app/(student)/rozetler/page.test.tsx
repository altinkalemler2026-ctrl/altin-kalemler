/**
 * Rozetler (Rozet Duvarı) sayfa testleri — AK-18.
 *
 * - Auth gate: oturum yoksa /login'e redirect.
 * - Gerçek rozetler listelenir; kazanım tarihi Türkçe gösterilir.
 * - Rozet yoksa "Henüz rozet kazanılmadı" boş durumu; SAHTE rozet yok.
 * - Servis hatasında güvenli Türkçe uyarı; ham hata metni sızmaz.
 */

import { render, screen, within } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

const redirectMock = vi.hoisted(() =>
  vi.fn((_url: string) => {
    throw new Error(`REDIRECT:${_url}`)
  })
)
const createClientMock = vi.hoisted(() => vi.fn())
const fetchGamificationProfileMock = vi.hoisted(() => vi.fn())

vi.mock("next/navigation", () => ({
  redirect: (url: string) => redirectMock(url),
}))

vi.mock("@/lib/supabase/server", () => ({
  createClient: createClientMock,
}))

vi.mock("@/lib/gamification/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gamification/service")>()
  return {
    ...actual,
    fetchGamificationProfile: (...args: unknown[]) =>
      fetchGamificationProfileMock(...args),
  }
})

function mockUser(user: { id: string } | null) {
  createClientMock.mockResolvedValue({
    auth: {
      getUser: vi.fn().mockResolvedValue({ data: { user } }),
    },
  })
}

import RozetlerLoading from "./loading"
import RozetlerPage from "./page"

const PROFILE_WITH_BADGES = {
  xp: {
    totalXp: 120,
    level: 2,
    maxLevel: 10,
    nextLevelRequiredTotalXp: 200,
    xpToNextLevel: 80,
  },
  streak: { current: 0, longest: 0, lastActivityDay: null },
  dailyQuota: { day: null, questionsUsed: 0, limit: 40, remaining: 40 },
  badges: [
    { badgeCode: "ilk_adim", name: "İlk Adım", grantedAt: "2026-12-01T10:00:00Z" },
    { badgeCode: "seri_3", name: "3 Günlük Seri", grantedAt: null },
  ],
}

const PROFILE_EMPTY = {
  ...PROFILE_WITH_BADGES,
  badges: [],
}

describe("RozetlerPage", () => {
  it("auth yoksa /login'e redirect eder", async () => {
    mockUser(null)
    await expect(RozetlerPage()).rejects.toThrow("REDIRECT:/login")
  })

  it("gerçek rozetler ve Türkçe kazanım tarihi gösterilir", async () => {
    mockUser({ id: "u1" })
    fetchGamificationProfileMock.mockResolvedValue(PROFILE_WITH_BADGES)

    render(await RozetlerPage())

    const list = screen.getByRole("list", { name: "Kazanılan rozetler" })
    const items = within(list).getAllByRole("listitem")
    expect(items).toHaveLength(2)
    expect(items[0].textContent).toContain("İlk Adım")
    expect(items[0].textContent).toContain("2026")
    expect(items[1].textContent).toContain("3 Günlük Seri")
    expect(items[1].textContent).toContain("Kazanım tarihi kayıtlı değil")
  })

  it("rozet yoksa boş durum gösterilir; sahte rozet üretilmez", async () => {
    mockUser({ id: "u1" })
    fetchGamificationProfileMock.mockResolvedValue(PROFILE_EMPTY)

    render(await RozetlerPage())

    expect(screen.getByText("Henüz rozet kazanılmadı")).toBeInTheDocument()
    expect(screen.queryByRole("list", { name: "Kazanılan rozetler" })).toBeNull()
    // Prototip DEMO rozetleri üretimde yoktur:
    expect(screen.queryByText("İlk Galibiyet")).toBeNull()
  })

  it("yükleniyor durumu aria-busy iskeleti gösterir", () => {
    render(<RozetlerLoading />)
    expect(document.querySelector('[aria-busy="true"]')).toBeInTheDocument()
  })

  it("servis hatasında güvenli uyarı; ham hata sızmaz", async () => {
    mockUser({ id: "u1" })
    fetchGamificationProfileMock.mockRejectedValue(new Error("raw-rpc-failure"))

    render(await RozetlerPage())

    expect(screen.getByText("Rozetler yüklenemedi")).toBeInTheDocument()
    expect(screen.queryByText("Henüz rozet kazanılmadı")).toBeNull()
    expect(screen.queryByText(/raw-rpc-failure/)).toBeNull()
  })
})
