/**
 * AkademiNav testleri (Client Component, AK-18).
 *
 * - Tum baglantilar GERCEK rotalara gider (404/bos sahte sayfa yok).
 * - Aktif rota aria-current="page" ile isaretlenir.
 * - Alt nav "Menü" cekmecesi ek bolumleri acar; Esc ve Kapat kapatir.
 * - Cikis Yap, logout sunucu eylemini cagirir.
 */

import { render, screen, fireEvent, waitFor, within } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const usePathnameMock = vi.hoisted(() => vi.fn())

vi.mock("next/navigation", () => ({
  usePathname: usePathnameMock,
}))

import AkademiNav from "./AkademiNav"

beforeEach(() => {
  usePathnameMock.mockReset()
  usePathnameMock.mockReturnValue("/dashboard")
})

function allLinkHrefs(): string[] {
  return screen
    .getAllByRole("link")
    .map((link) => link.getAttribute("href") ?? "")
}

describe("AkademiNav", () => {
  it("Akademi navigasyonundaki her bolum gercek bir rotaya baglanir", () => {
    render(<AkademiNav nickname="qa-ogrenci" logout={vi.fn()} />)

    const hrefs = allLinkHrefs()
    for (const route of [
      "/dashboard",
      "/training",
      "/ilerleme",
      "/tekrar",
      "/competition",
      "/league",
      "/rozetler",
      "/dolap",
      "/profile",
    ]) {
      expect(hrefs).toContain(route)
    }
  })

  it("her Akademi etiketi bir rotaya karsilik gelir", () => {
    render(<AkademiNav nickname="qa-ogrenci" logout={vi.fn()} />)

    for (const label of [
      "Görev Panosu",
      "Bölümler",
      "İlerleme",
      "Tekrar",
      "Stadyum",
      "Lig",
      "Rozetler",
      "Dolap",
      "Öğrenci Kartı",
    ]) {
      expect(screen.getAllByRole("link", { name: label }).length).toBeGreaterThan(0)
    }
  })

  it("aktif rota aria-current ile isaretlenir", () => {
    usePathnameMock.mockReturnValue("/rozetler")
    render(<AkademiNav nickname="qa-ogrenci" logout={vi.fn()} />)

    const rozetLinks = screen.getAllByRole("link", { name: "Rozetler" })
    expect(
      rozetLinks.some((l) => l.getAttribute("aria-current") === "page")
    ).toBe(true)

    const dashboardLinks = screen.getAllByRole("link", { name: "Görev Panosu" })
    expect(
      dashboardLinks.some((l) => l.getAttribute("aria-current") === "page")
    ).toBe(false)
  })

  it("alt menu cekmecesi ek bolumleri acar, Esc/Kapat kapatir", () => {
    render(<AkademiNav nickname="qa-ogrenci" logout={vi.fn()} />)

    fireEvent.click(screen.getByRole("button", { name: /Menü/ }))
    const drawer = screen.getByText("Akademi — diğer bölümler").closest("div")
    expect(drawer).not.toBeNull()
    expect(within(drawer as HTMLElement).getByText("Rozetler")).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: "Kapat" }))
    expect(screen.queryByText("Akademi — diğer bölümler")).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: /Menü/ }))
    fireEvent.keyDown(document, { key: "Escape" })
    expect(screen.queryByText("Akademi — diğer bölümler")).not.toBeInTheDocument()
  })

  it("Cikis Yap logout sunucu eylemini cagirir", async () => {
    const logoutMock = vi.fn().mockResolvedValue(undefined)
    render(<AkademiNav nickname="qa-ogrenci" logout={logoutMock} />)

    fireEvent.click(screen.getByRole("button", { name: "Çıkış Yap" }))

    await waitFor(() => expect(logoutMock).toHaveBeenCalled())
  })

  it("takma ad gorunur", () => {
    render(<AkademiNav nickname="qa-ogrenci" logout={vi.fn()} />)
    expect(screen.getByText("@qa-ogrenci")).toBeInTheDocument()
  })
})
