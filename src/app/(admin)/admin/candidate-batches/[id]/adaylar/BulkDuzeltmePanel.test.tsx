/**
 * AK-BULK-DUZELTME-01 — BulkDuzeltmePanel arayüz sözleşmesi.
 *
 * Sunucu aksiyonu TAKLİT edilerek yalnız arayüz doğrulanır:
 *   1. Liste varsayılan olarak yalnız denetimde geçmeyen adayları gösterir.
 *   2. Not yazılmadan ve seçim boşken gönderim düğmesi kilitlidir.
 *   3. "Filtrelenenlerin tümünü seç" görünen adayları seçime doldurur.
 *   4. Gönderim TEK sunucu çağrısıdır; formData aday kimlikleri + not +
 *      gönderim anahtarını taşır; aynı panelde ikinci tık AYNI anahtarı
 *      gönderir (sunucu mevcut göreve döner — idempotans sunucuda testli).
 *   5. Sonuç bloğu aday bazında durum + görev etiketini gösterir.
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

const sendAction = vi.fn()

vi.mock("./bulk-duzeltme-actions", () => ({
  bulkSendToCorrectionAction: sendAction,
}))

const { default: BulkDuzeltmePanel } = await import("./BulkDuzeltmePanel")

function gate(status: string | null, score: number | null = 1) {
  return {
    runId: null,
    status,
    humanDecision: null,
    humanReviewRequired: false,
    score,
    model: null,
  }
}

function row(
  overrides: Partial<BulkCandidateRow> & {
    stagingQuestionId: string
    candidatePosition: number
  }
): BulkCandidateRow {
  return {
    clientQuestionId: null,
    stagingStatus: "validating",
    gradeLevel: 9,
    subjectName: "Matematik",
    topicName: "SAYILAR",
    subtopicName: null,
    outcomeCode: "MAT.9.1.1",
    questionText: "Soru metni",
    options: { A: null, B: null, C: null, D: null, E: null },
    gates: {
      answer: gate("verified"),
      curriculum: gate("verified"),
      quality: gate("rejected"),
      solve_time: gate(null, null),
      originality: gate(null, null),
    },
    readiness: {
      status: "human_review_required",
      score: 0.5,
      blockers: ["question_quality_not_passed"],
      warnings: [],
      evaluatedAt: null,
    },
    bulk: EMPTY_COUNTS,
    group: "needs_fix",
    ...overrides,
  }
}

const FAILING_1 = row({
  stagingQuestionId: "11111111-1111-4111-8111-111111111111",
  candidatePosition: 1,
  clientQuestionId: "M9-ILK-001",
})
const FAILING_2 = row({
  stagingQuestionId: "22222222-2222-4222-8222-222222222222",
  candidatePosition: 2,
  clientQuestionId: "M10-ILK-002",
  gradeLevel: 10,
})
const READY = row({
  stagingQuestionId: "33333333-3333-4333-8333-333333333333",
  candidatePosition: 3,
  clientQuestionId: "M9-ILK-003",
  group: "ready_for_approval",
})

function renderPanel(candidates: BulkCandidateRow[] = [FAILING_1, FAILING_2, READY]) {
  return render(
    <BulkDuzeltmePanel
      batchId="4723d8fa-20b5-469d-a50b-344033d6b16a"
      candidates={candidates}
    />
  )
}

const SONUC = {
  ok: true,
  ozet: { toplam: 2, gonderilen: 1, mevcut: 1, beklemede: 0, basarisiz: 0 },
  satirlar: [
    {
      stagingQuestionId: FAILING_1.stagingQuestionId,
      candidatePosition: 1,
      adayKodu: "M9-ILK-001",
      durum: "gonderildi" as const,
      gorev: "ALT-65",
      message: "Düzeltme görevi açıldı: ALT-65.",
    },
    {
      stagingQuestionId: FAILING_2.stagingQuestionId,
      candidatePosition: 2,
      adayKodu: "M10-ILK-002",
      durum: "mevcut_gorevden_devam" as const,
      gorev: null,
      message: "Bu aday için açık düzeltme görevi zaten var; ikinci görev açılmadı.",
    },
  ],
  message: "Toplu düzeltme gönderimi: 1 aday için görev açıldı, 1 mevcut göreve bağlandı.",
}

beforeEach(() => {
  sendAction.mockReset()
  sendAction.mockResolvedValue(SONUC)
})

describe("BulkDuzeltmePanel — kapsam ve kilitler", () => {
  it("liste varsayılan olarak yalnız geçmeyen adayları gösterir; onay bekleyen liste dışıdır", () => {
    renderPanel()
    expect(screen.getByText(/M9-ILK-001/)).toBeInTheDocument()
    expect(screen.getByText(/M10-ILK-002/)).toBeInTheDocument()
    expect(screen.queryByText(/M9-ILK-003/)).not.toBeInTheDocument()
  })

  it("not ve seçim yokken gönderim kilitlidir", () => {
    renderPanel()
    expect(
      screen.getByRole("button", { name: /Geçmeyenleri düzeltmeye gönder \(0\)/ })
    ).toBeDisabled()
    expect(sendAction).not.toHaveBeenCalled()
  })
})

describe("BulkDuzeltmePanel — gönderim akışı", () => {
  it("tümünü seç + not → tek sunucu çağrısı; formData kimlik+not+anahtar taşır", async () => {
    renderPanel()
    fireEvent.click(
      screen.getByRole("button", { name: "Filtrelenenlerin tümünü seç (2)" })
    )
    fireEvent.change(screen.getByLabelText(/Ortak düzeltme notu/), {
      target: { value: "Çeldirici B doğrulanabilir bilgi hatası içeriyor." },
    })

    const sendButton = screen.getByRole("button", {
      name: "Geçmeyenleri düzeltmeye gönder (2)",
    })
    expect(sendButton).toBeEnabled()
    fireEvent.click(sendButton)

    await waitFor(() => expect(sendAction).toHaveBeenCalledTimes(1))
    const formData = sendAction.mock.calls[0]![0] as FormData
    expect(formData.getAll("candidateIds")).toHaveLength(2)
    expect(String(formData.get("note"))).toContain("Çeldirici B")
    expect(String(formData.get("submissionKey"))).toMatch(/^toplu-/)
  })

  it("aynı panelde ikinci tık AYNI gönderim anahtarını kullanır (tekrarda mevcut göreve döner)", async () => {
    renderPanel()
    fireEvent.click(
      screen.getByRole("button", { name: "Filtrelenenlerin tümünü seç (2)" })
    )
    fireEvent.change(screen.getByLabelText(/Ortak düzeltme notu/), {
      target: { value: "İfade netleştirilmeli." },
    })
    fireEvent.click(
      screen.getByRole("button", { name: "Geçmeyenleri düzeltmeye gönder (2)" })
    )
    await waitFor(() => expect(sendAction).toHaveBeenCalledTimes(1))
    fireEvent.click(
      screen.getByRole("button", { name: "Geçmeyenleri düzeltmeye gönder (2)" })
    )
    await waitFor(() => expect(sendAction).toHaveBeenCalledTimes(2))
    const first = sendAction.mock.calls[0]![0] as FormData
    const second = sendAction.mock.calls[1]![0] as FormData
    expect(first.get("submissionKey")).toBe(second.get("submissionKey"))
  })

  it("sonuç bloğu aday bazında durum ve görev etiketini gösterir", async () => {
    renderPanel()
    fireEvent.click(
      screen.getByRole("button", { name: "Filtrelenenlerin tümünü seç (2)" })
    )
    fireEvent.change(screen.getByLabelText(/Ortak düzeltme notu/), {
      target: { value: "Çeldirici düzeltilmeli." },
    })
    fireEvent.click(
      screen.getByRole("button", { name: "Geçmeyenleri düzeltmeye gönder (2)" })
    )
    await waitFor(() =>
      expect(
        screen.getByText("Toplu düzeltme gönderimi: 1 aday için görev açıldı, 1 mevcut göreve bağlandı.")
      ).toBeInTheDocument()
    )
    expect(screen.getByText(/Görev: ALT-65/)).toBeInTheDocument()
    expect(screen.getByText(/ikinci görev açılmadı/)).toBeInTheDocument()
  })
})
