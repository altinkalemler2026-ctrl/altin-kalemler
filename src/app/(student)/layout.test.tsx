/**
 * (student) layout testleri — AK-19.
 *
 * - Auth kapısı: oturum yoksa tüm öğrenci alanı /login'e yönlendirilir.
 * - Akademi navigasyonu kabukta tek başına render edilir ve gerçek
 *   rotalara bağlıdır; içerik kabuğun içinde görünür.
 */

import { render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

const redirectMock = vi.hoisted(() =>
  vi.fn((_url: string) => {
    throw new Error(`REDIRECT:${_url}`)
  })
)
const createClientMock = vi.hoisted(() => vi.fn())
const usePathnameMock = vi.hoisted(() => vi.fn())

vi.mock("next/navigation", () => ({
  redirect: (url: string) => redirectMock(url),
  usePathname: usePathnameMock,
}))

vi.mock("@/lib/supabase/server", () => ({
  createClient: createClientMock,
}))

function mockSession(user: { id: string } | null) {
  createClientMock.mockResolvedValue({
    auth: {
      getUser: vi.fn().mockResolvedValue({ data: { user } }),
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          single: async () =>
            user
              ? { data: { nickname: "qa-ogrenci" }, error: null }
              : { data: null, error: { message: "yok" } },
        }),
      }),
    }),
  })
}

import StudentLayout from "./layout"

describe("(student) layout", () => {
  it("oturum yoksa /login'e yönlendirir (tüm öğrenci rotaları)", async () => {
    usePathnameMock.mockReturnValue("/dashboard")
    mockSession(null)

    await expect(
      StudentLayout({ children: <main>içerik</main> })
    ).rejects.toThrow("REDIRECT:/login")
  })

  it("oturum varsa Akademi navigasyonu ve içerik render edilir", async () => {
    usePathnameMock.mockReturnValue("/rozetler")
    mockSession({ id: "u1" })

    render(await StudentLayout({ children: <main>İçerik gövdesi</main> }))

    expect(screen.getByText("İçerik gövdesi")).toBeInTheDocument()
    // Akademi bağlantıları gerçek rotalara bağlı:
    const hrefs = screen
      .getAllByRole("link")
      .map((l) => l.getAttribute("href"))
    for (const route of [
      "/dashboard",
      "/training",
      "/ilerleme",
      "/competition",
      "/league",
      "/rozetler",
      "/dolap",
      "/profile",
    ]) {
      expect(hrefs).toContain(route)
    }
    // Tek navigasyon: eski StudentNav kaldırıldı, etiketler Akademi dilinde.
    expect(screen.getAllByRole("link", { name: "Görev Panosu" }).length).toBeGreaterThan(0)
  })
})
