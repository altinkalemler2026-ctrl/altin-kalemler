/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import KasaAktarimForm from "./KasaAktarimForm"
import type { KasaYerlesimHedefi } from "@/lib/admin/candidate-vault-placement"

afterEach(() => {
  cleanup()
})

function hedef(overrides: Partial<KasaYerlesimHedefi> = {}): KasaYerlesimHedefi {
  return {
    durum: "yerlesebilir",
    sebepKodu: null,
    sebepListesi: [],
    stagingId: "fa00000b-0000-4000-8000-00000000000b",
    adayKodu: "QA-TASIM-B-001",
    talepId: "fa000001-0000-4000-8000-000000000001",
    talepDurumu: "approved",
    sinif: 9,
    ders: "Matematik",
    kazanım: "MAT.9.1.1",
    zorluk: "easy",
    kasaId: "9623ce79-8f1a-43da-8b98-1cf7da9a35f8",
    kasaKodu: "9.Matematik.kolay.13",
    kasaHafta: 13,
    altKonuId: "a6090000-0000-4000-8000-000000000001",
    altKonuAdi: "Üslü/Köklü",
    altKonuBelirsiz: false,
    altKonuSecenekleri: [],
    soruId: "11111111-1111-4111-8111-111111111111",
    soruKodu: "QA-TASIM-B-001",
    soruOnayli: true,
    soruAktif: true,
    umyelikId: null,
    umyelikDurumu: null,
    yerlesimId: null,
    yerlesimDurumu: null,
    ...overrides,
  }
}

describe("KasaAktarimForm", () => {
  it("yerlesebilir: hedef kasa kodlu düğme açılır, kimlikler hidden taşınır", () => {
    render(
      <KasaAktarimForm
        action={vi.fn()}
        hedef={hedef()}
        batchId="fa000002-0000-4000-8000-000000000002"
        candidatePosition={2}
      />,
    )
    const dugme = screen.getByRole("button", { name: /9\.Matematik\.kolay\.13/ })
    expect(dugme).toBeEnabled()
    const form = dugme.closest("form")!
    expect(
      (form.querySelector("[name=stagingQuestionId]") as HTMLInputElement)
        .value,
    ).toBe("fa00000b-0000-4000-8000-00000000000b")
    expect(
      (form.querySelector("[name=candidatePosition]") as HTMLInputElement)
        .value,
    ).toBe("2")
  })

  it("soru_pasif: etkinleştirme metnini gösterir", () => {
    render(
      <KasaAktarimForm
        action={vi.fn()}
        hedef={hedef({ durum: "soru_pasif", soruAktif: false })}
        batchId="fa000002-0000-4000-8000-000000000002"
        candidatePosition={2}
      />,
    )
    expect(
      screen.getByRole("button", { name: /etkinleştir/i }),
    ).toBeInTheDocument()
  })

  it("zaten_yerlesik: tekrar deneme artışı olmadığını söyler", () => {
    render(
      <KasaAktarimForm
        action={vi.fn()}
        hedef={hedef({ durum: "zaten_yerlesik", umyelikId: "22222222-2222-4222-8222-222222222222" })}
        batchId="fa000002-0000-4000-8000-000000000002"
        candidatePosition={2}
      />,
    )
    expect(screen.getByRole("button", { name: /mükerrer engelli/i })).toBeInTheDocument()
    expect(screen.getByText(/yeni soru veya ikinci üyelik oluşturmaz/i)).toBeInTheDocument()
  })

  it("alt konu belirsizse zorunlu seçici açılır", () => {
    render(
      <KasaAktarimForm
        action={vi.fn()}
        hedef={hedef({
          durum: "soru_pasif",
          soruAktif: false,
          altKonuId: null,
          altKonuAdi: null,
          altKonuBelirsiz: true,
          altKonuSecenekleri: [
            { id: "a6090000-0000-4000-8000-000000000001", ad: "Üslü/Köklü", ilkHafta: 1 },
            { id: "a6090000-0000-4000-8000-000000000002", ad: "Aralıklar", ilkHafta: 3 },
          ],
        })}
        batchId="fa000002-0000-4000-8000-000000000002"
        candidatePosition={1}
      />,
    )
    const secici = screen.getByRole("combobox", { name: /alt konu/i }) as HTMLSelectElement
    expect(secici.required).toBe(true)
    expect(secici.options).toHaveLength(3)
  })
})
