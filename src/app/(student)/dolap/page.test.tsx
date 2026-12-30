/**
 * Dolap sayfa testleri — AK-18.
 *
 * - Auth gate: oturum yoksa /login'e redirect.
 * - Karakter seçimi GERÇEK avatar kataloğundan beslenir (Faz 10).
 * - KATALOG boşsa/hatalıysa açık boş/hata durumu gösterilir.
 * - Kıyafet bölümü yalnız V2 durum metnidir: sahte kıyafet/karakter yok.
 */

import { render, screen, within } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

const redirectMock = vi.hoisted(() =>
  vi.fn((_url: string) => {
    throw new Error(`REDIRECT:${_url}`)
  })
)
const createClientMock = vi.hoisted(() => vi.fn())
const fetchOwnProfileSummaryMock = vi.hoisted(() => vi.fn())
const fetchAvatarCatalogMock = vi.hoisted(() => vi.fn())

vi.mock("next/navigation", () => ({
  redirect: (url: string) => redirectMock(url),
}))

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}))

vi.mock("@/lib/supabase/server", () => ({
  createClient: createClientMock,
}))

vi.mock("@/lib/profile/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/profile/service")>()
  return {
    ...actual,
    fetchOwnProfileSummary: (...args: unknown[]) =>
      fetchOwnProfileSummaryMock(...args),
    fetchAvatarCatalog: (...args: unknown[]) => fetchAvatarCatalogMock(...args),
  }
})

function mockUser(user: { id: string } | null) {
  createClientMock.mockResolvedValue({
    auth: {
      getUser: vi.fn().mockResolvedValue({ data: { user } }),
    },
  })
}

import DolapLoading from "./loading"
import DolapPage from "./page"

const SUMMARY = {
  nickname: "qa-ogrenci",
  gradeLevel: 9,
  avatar: { code: "avatar_a", name: "Fil" },
}

const CATALOG = {
  status: "available" as const,
  options: [
    { code: "avatar_a", name: "Fil", description: null },
    { code: "avatar_b", name: "Baykuş", description: "Gezgin baykuş" },
  ],
}

describe("DolapPage", () => {
  it("auth yoksa /login'e redirect eder", async () => {
    mockUser(null)
    await expect(DolapPage()).rejects.toThrow("REDIRECT:/login")
  })

  it("karakterler gerçek katalogdan gelir; seçili karakter işaretlidir", async () => {
    mockUser({ id: "u1" })
    fetchOwnProfileSummaryMock.mockResolvedValue(SUMMARY)
    fetchAvatarCatalogMock.mockResolvedValue(CATALOG)

    render(await DolapPage())

    expect(screen.getByRole("radio", { name: /Fil/ })).toBeInTheDocument()
    expect(screen.getByRole("radio", { name: /Baykuş/ })).toBeInTheDocument()
    expect(screen.getByText("(Seçili)")).toBeInTheDocument()
  })

  it("kıyafet bölümü yalnız V2 durumudur; sahte kıyafet/karakter yoktur", async () => {
    mockUser({ id: "u1" })
    fetchOwnProfileSummaryMock.mockResolvedValue(SUMMARY)
    fetchAvatarCatalogMock.mockResolvedValue(CATALOG)

    render(await DolapPage())

    expect(screen.getByText("Kıyafet ve kozmetikler")).toBeInTheDocument()
    const clothingSection = screen.getByRole("region", {
      name: "Kıyafet ve kozmetikler",
    })
    expect(
      within(clothingSection).getByText(/V2/)
    ).toBeInTheDocument()
    // Prototip DEMO kıyafetleri üretimde yoktur:
    expect(screen.queryByText("Altın Kep")).toBeNull()
    expect(screen.queryByText("Kupa Atkısı")).toBeNull()
  })

  it("katalog boşsa açık boş durum gösterilir", async () => {
    mockUser({ id: "u1" })
    fetchOwnProfileSummaryMock.mockResolvedValue(SUMMARY)
    fetchAvatarCatalogMock.mockResolvedValue({ status: "empty", options: [] })

    render(await DolapPage())

    expect(screen.getByText("Karakterler hazırlanıyor")).toBeInTheDocument()
    expect(screen.queryByRole("radio")).toBeNull()
  })

  it("yükleniyor durumu aria-busy iskeleti gösterir", () => {
    render(<DolapLoading />)
    expect(document.querySelector('[aria-busy="true"]')).toBeInTheDocument()
  })

  it("katalog yüklenemezse uyarı gösterilir, sahte seçenek üretilmez", async () => {
    mockUser({ id: "u1" })
    fetchOwnProfileSummaryMock.mockResolvedValue(SUMMARY)
    fetchAvatarCatalogMock.mockRejectedValue(new Error("raw-catalog-failure"))

    render(await DolapPage())

    expect(screen.getByText("Karakter listesi yüklenemedi")).toBeInTheDocument()
    expect(screen.queryByRole("radio")).toBeNull()
    expect(screen.queryByText(/raw-catalog-failure/)).toBeNull()
  })
})
