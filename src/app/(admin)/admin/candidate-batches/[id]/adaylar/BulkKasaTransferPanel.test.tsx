/**
 * AK-BULK-KASA-01 — BulkKasaTransferPanel arayüz sözleşmesi.
 *
 * Sunucu aksiyonları TAKLİT edilerek yalnız arayüz doğrulanır:
 *   1. İlk render'da aktarma (yazma) düğmesi YOKTUR; yalnız önizleme vardır.
 *   2. Önizleme yapılmadan seçim değişirse yazma düğmesi açılmaz.
 *   3. "Filtrelenenlerin tümünü seç" görünen adayları seçime doldurur.
 *   4. Önizleme sonrası yazma düğmesi yalnız aktarılabilir sayısıyla gelir;
 *      tıklama TEK sunucu çağrısı yapar ve bekleyen satırlar gerekçesiyle
 *      listelenir.
 * Sunucu tarafı hedef çözümleme/idempotans `bulk-kasa-aktarim-actions.test.ts`
 * içinde ayrıca doğrulanır.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type { BulkCandidateRow, BulkTaskCounts } from "@/lib/admin/bulk-gate-control"

const EMPTY_COUNTS: BulkTaskCounts = {
  pending: 0,
  running: 0,
  completed: 0,
  failed: 0,
  skipped: 0,
}

const previewAction = vi.fn()
const executeAction = vi.fn()

vi.mock("./bulk-kasa-aktarim-actions", () => ({
  previewBulkKasaTransferAction: previewAction,
  executeBulkKasaTransferAction: executeAction,
}))

const { default: BulkKasaTransferPanel } = await import("./BulkKasaTransferPanel")

function row(overrides: Partial<BulkCandidateRow> & { stagingQuestionId: string; candidatePosition: number }): BulkCandidateRow {
  return {
    clientQuestionId: null,
    stagingStatus: "needs_review",
    gradeLevel: 9,
    subjectName: "Matematik",
    topicName: "SAYILAR",
    subtopicName: null,
    outcomeCode: "MAT.9.1.1",
    questionText: "Soru metni",
    options: { A: null, B: null, C: null, D: null, E: null },
    gates: {},
    readiness: { status: "ready_for_human_review", score: 1, blockers: [], warnings: [], evaluatedAt: null },
    bulk: EMPTY_COUNTS,
    group: "ready_for_approval",
    ...overrides,
  }
}

const ROW_1 = row({
  stagingQuestionId: "11111111-1111-4111-8111-111111111111",
  candidatePosition: 1,
  clientQuestionId: "M9-ILK-001",
})
const ROW_2 = row({
  stagingQuestionId: "22222222-2222-4222-8222-222222222222",
  candidatePosition: 2,
  clientQuestionId: "M10-ILK-002",
  gradeLevel: 10,
})

function renderPanel(candidates: BulkCandidateRow[] = [ROW_1, ROW_2]) {
  return render(
    <BulkKasaTransferPanel
      batchId="4723d8fa-20b5-469d-a50b-344033d6b16a"
      candidates={candidates}
    />
  )
}

const PREVIEW_SONUÇ = {
  ok: true,
  ozet: { toplam: 2, aktarilabilir: 1, yerlesen: 0, zaten: 0, bekleyen: 1, basarisiz: 0 },
  satirlar: [
    {
      stagingQuestionId: ROW_1.stagingQuestionId,
      candidatePosition: 1,
      adayKodu: "M9-ILK-001",
      durum: "aktarilabilir" as const,
      kasaKodu: "KASA-9.1.1-kolay-01",
      soruKodu: "SRT-0001",
      gerekce: null,
    },
    {
      stagingQuestionId: ROW_2.stagingQuestionId,
      candidatePosition: 2,
      adayKodu: "M10-ILK-002",
      durum: "secur_bekliyor" as const,
      kasaKodu: null,
      soruKodu: null,
      gerekce: "Alt konu çözülemedi; aday detayından seçim yapın.",
    },
  ],
  message: "Önizleme tamamlandı: 1 aday aktarılabilir, 1 aday gerekçeli bekliyor.",
}

const AKTARIM_SONUÇ = {
  ok: true,
  ozet: { toplam: 2, aktarilabilir: 1, yerlesen: 1, zaten: 0, bekleyen: 1, basarisiz: 0 },
  satirlar: PREVIEW_SONUÇ.satirlar,
  message: "Aktarma tamamlandı: 1 aday yerleşti.",
}

beforeEach(() => {
  previewAction.mockReset()
  executeAction.mockReset()
  previewAction.mockResolvedValue(PREVIEW_SONUÇ)
  executeAction.mockResolvedValue(AKTARIM_SONUÇ)
})

describe("BulkKasaTransferPanel — yazma kilidi", () => {
  it("ilk render'da aktarma düğmesi YOKTUR; seçim yokken önizleme kilitlidir", () => {
    renderPanel()
    expect(
      screen.queryByRole("button", { name: /kasalara aktar/i })
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "Hedef kasaları önizle (yazmaz)" })
    ).toBeDisabled()
    expect(previewAction).not.toHaveBeenCalled()
  })

  it("önizleme yapılmadan hiçbir sunucu yazma çağrısı olmaz", () => {
    renderPanel()
    fireEvent.click(
      screen.getByRole("button", { name: "Filtrelenenlerin tümünü seç (2)" })
    )
    expect(executeAction).not.toHaveBeenCalled()
  })
})

describe("BulkKasaTransferPanel — önizleme → tek tıklama", () => {
  it("önizleme sonrası yazma düğmesi yalnız aktarılabilir sayısıyla açılır; tıklama tek çağrı yapar", async () => {
    renderPanel()
    fireEvent.click(
      screen.getByRole("button", { name: "Filtrelenenlerin tümünü seç (2)" })
    )
    expect(screen.getByText(/Aday seçimi \(2 seçili\)/)).toBeInTheDocument()

    fireEvent.click(
      screen.getByRole("button", { name: "Hedef kasaları önizle (yazmaz)" })
    )
    await waitFor(() => expect(previewAction).toHaveBeenCalledTimes(1))

    const transferButton = await screen.findByRole("button", {
      name: "Önizlenen 1 adayı kasalara aktar",
    })
    expect(transferButton).toBeEnabled()
    // Bekleyen satır gerekçesiyle görünür
    expect(screen.getByText(/Alt konu çözülemedi/)).toBeInTheDocument()

    fireEvent.click(transferButton)
    await waitFor(() => expect(executeAction).toHaveBeenCalledTimes(1))
    const formData = executeAction.mock.calls[0]![0] as FormData
    expect(formData.getAll("candidateIds")).toHaveLength(2)
    await waitFor(() =>
      expect(screen.getByText("Aktarma tamamlandı: 1 aday yerleşti.")).toBeInTheDocument()
    )
  })

  it("sınıf filtresi yalnız görünen adayları seçer; sayaç dürüsttür", () => {
    renderPanel()
    fireEvent.change(screen.getByLabelText("Sınıf filtresi"), {
      target: { value: "10" },
    })
    fireEvent.click(
      screen.getByRole("button", { name: "Filtrelenenlerin tümünü seç (1)" })
    )
    expect(screen.getByText(/Aday seçimi \(1 seçili\)/)).toBeInTheDocument()
    expect(screen.queryByText(/M9-ILK-001/)).not.toBeInTheDocument()
  })
})
