/**
 * WP-10 — BulkControlPanel toplu nihai onay iki adımlı akışı.
 *
 * Kapsam: canlı DB'de onaya uygun aday bulunmadığı için "Onaya git" →
 * "Onayı gerçekleştir" ikinci adımı canlı tıklamada DOĞRULANAMAZ.
 * Bu test, sunucu aksiyonu TAKLİT EDEREK (mock) yalnız arayüzün iki adımlı
 * yapısını doğrular:
 *   1. "Onaya git" düğmesi ikinci adım olmadan render edilir.
 *   2. "Onaya git" -> ikinci adım ("Onayı gerçekleştir" / "Vazgeç") açılır.
 *   3. "Vazgeç" ikinci adımı kapatır.
 *   4. Uygun olmayan aday onay listesine GİRMEZ (fail-closed).
 *   5. Hiçbir aday varsayılan olarak seçili gelmez.
 *
 * Sunucu tarafı yetki/uygunluk yeniden türetimi `bulk-actions.test.ts`
 * içinde ayrıca doğrulanır; bu test onayı TETİKLEMEZ.
 */

import { fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

import type {
  BulkCandidateRow,
  BulkTaskCounts,
} from "@/lib/admin/bulk-gate-control"

const bulkApproveCandidatesAction = vi.fn(async () => ({
  ok: true,
  approvedCount: 0,
  failedCount: 0,
  outcomes: [],
}))

vi.mock("./bulk-actions", () => ({
  bulkApproveCandidatesAction,
  previewBulkGatePlanAction: vi.fn(async () => ({
    ok: false,
    message: "testte kullanılmaz",
  })),
  retryFailedBulkGateTasksAction: vi.fn(),
  setBulkGateStopAction: vi.fn(),
  startBulkGateControlAction: vi.fn(),
}))

const { default: BulkControlPanel } = await import("./BulkControlPanel")

const EMPTY_COUNTS: BulkTaskCounts = {
  pending: 0,
  running: 0,
  completed: 0,
  failed: 0,
  skipped: 0,
}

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

function eligibleRow(): BulkCandidateRow {
  return {
    stagingQuestionId: "11111111-1111-4111-8111-111111111111",
    candidatePosition: 1,
    clientQuestionId: "M9-ILK-001",
    stagingStatus: "needs_review",
    gradeLevel: 9,
    subjectName: "Matematik",
    topicName: "SAYILAR",
    subtopicName: null,
    outcomeCode: "MAT.9.1.1",
    questionText: "2 + 3 kaçtır?",
    options: { A: "4", B: "5", C: "6", D: "7", E: "8" },
    gates: {
      answer: gate("verified"),
      curriculum: gate("verified"),
      quality: gate("verified"),
      solve_time: gate("verified"),
      originality: gate("verified"),
    },
    readiness: {
      status: "ready_for_human_review",
      score: 1,
      blockers: [],
      warnings: [],
      evaluatedAt: "2026-10-22T00:00:00.000Z",
    },
    bulk: EMPTY_COUNTS,
    group: "ready_for_approval",
  }
}

function blockedRow(): BulkCandidateRow {
  return {
    ...eligibleRow(),
    stagingQuestionId: "22222222-2222-4222-8222-222222222222",
    candidatePosition: 41,
    clientQuestionId: "M11-ILK-001",
    gates: {
      answer: gate("verified"),
      curriculum: gate("topic_mismatch"),
      quality: gate("verified"),
      solve_time: gate(null),
      originality: gate(null),
    },
    readiness: {
      status: "blocked",
      score: 0.5,
      blockers: ["Müfredat uyumu kapısı geçmedi (Konu uyuşmazlığı)"],
      warnings: [],
      evaluatedAt: "2026-10-22T00:00:00.000Z",
    },
    group: "needs_fix",
  }
}

function renderPanel(candidates: BulkCandidateRow[]) {
  return render(
    <BulkControlPanel
      batchId="4723d8fa-20b5-469d-a50b-344033d6b16a"
      runs={[]}
      taskCounts={EMPTY_COUNTS}
      candidates={candidates}
    />
  )
}

describe("BulkControlPanel — toplu nihai onay (iki adım)", () => {
  beforeEach(() => {
    bulkApproveCandidatesAction.mockClear()
  })

  it("ikinci adım, 'Onaya git' tıklanmadan render edilmez", () => {
    renderPanel([eligibleRow(), blockedRow()])

    expect(screen.getByText(/Aday seçimi \(0 seçili\)/)).toBeInTheDocument()
    expect(screen.getByText(/1 aday uygun/)).toBeInTheDocument()
    // Onaya git düğmesi, onay listesinden aday işaretlenene kadar kilitlidir.
    expect(
      screen.getByRole("button", { name: "Onaya git (0 aday)" })
    ).toBeDisabled()
    expect(
      screen.queryByRole("button", { name: "Onayı gerçekleştir" })
    ).not.toBeInTheDocument()
  })

  it("'Onaya git' ikinci adımı açar, 'Vazgeç' kapatır; onay tetiklenmez", () => {
    renderPanel([eligibleRow(), blockedRow()])

    // Onay listesinden uygun aday işaretlenir (sunucu onayı tetiklenmez).
    const approvalSection = screen
      .getByText("Toplu nihai onay")
      .closest("section") as HTMLElement
    const approvalCheckbox = approvalSection.querySelector(
      'input[type="checkbox"]'
    ) as HTMLInputElement
    fireEvent.click(approvalCheckbox)

    const goButton = screen.getByRole("button", { name: "Onaya git (1 aday)" })
    expect(goButton).toBeEnabled()

    fireEvent.click(goButton)

    expect(
      screen.getByRole("button", { name: "Onayı gerçekleştir" })
    ).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Vazgeç" })).toBeInTheDocument()
    expect(
      screen.getByText(/1 aday onaylanacak\. Bu işlem soru bankasına taşır/)
    ).toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "Onaya git (1 aday)" })
    ).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: "Vazgeç" }))

    expect(
      screen.getByRole("button", { name: "Onaya git (1 aday)" })
    ).toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "Onayı gerçekleştir" })
    ).not.toBeInTheDocument()
    expect(bulkApproveCandidatesAction).not.toHaveBeenCalled()
  })
  it("sözleşmeye uygun olmayan aday onay listesine girmez", () => {
    renderPanel([eligibleRow(), blockedRow()])

    const approvalSection = screen
      .getByText("Toplu nihai onay")
      .closest("section") as HTMLElement

    expect(approvalSection.innerHTML).toContain("M9-ILK-001")
    expect(approvalSection.innerHTML).not.toContain("M11-ILK-001")
  })

  it("uygun aday yoksa onay düğmeleri hiç render edilmez", () => {
    renderPanel([blockedRow()])

    expect(screen.getByText(/Şu anda onaya uygun aday yok/)).toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: /Onaya git/ })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "Onayı gerçekleştir" })
    ).not.toBeInTheDocument()
    expect(bulkApproveCandidatesAction).not.toHaveBeenCalled()
  })
})

describe("BulkControlPanel — ders/sınıf filtresi ve 'Filtrelenenlerin tümünü seç'", () => {
  it("'Filtrelenenlerin tümünü seç' görünen adayları seçime doldurur", () => {
    renderPanel([eligibleRow(), blockedRow()])

    // Görünürlük: grup filtresini kaldır
    fireEvent.change(screen.getByLabelText("Filtre (toplu kapsam ve seçim listesi)"), {
      target: { value: "" },
    })

    const selectAll = screen.getByRole("button", {
      name: "Filtrelenenlerin tümünü seç (2)",
    })
    expect(screen.getByText(/Aday seçimi \(0 seçili\)/)).toBeInTheDocument()
    fireEvent.click(selectAll)
    expect(screen.getByText(/Aday seçimi \(2 seçili\)/)).toBeInTheDocument()

    fireEvent.click(
      screen.getByRole("button", { name: "Seçimi temizle" })
    )
    expect(screen.getByText(/Aday seçimi \(0 seçili\)/)).toBeInTheDocument()
  })

  it("sınıf filtresi listeyi daraltır; seçim sayacı dürüst kalır", () => {
    renderPanel([
      eligibleRow(), // 9. sınıf
      { ...blockedRow(), gradeLevel: 9 },
      {
        ...blockedRow(),
        stagingQuestionId: "33333333-3333-4333-8333-333333333333",
        candidatePosition: 42,
        clientQuestionId: "M10-ILK-001",
        gradeLevel: 10,
      },
    ])

    fireEvent.change(screen.getByLabelText("Filtre (toplu kapsam ve seçim listesi)"), {
      target: { value: "" },
    })
    fireEvent.change(screen.getByLabelText("Sınıf filtresi"), {
      target: { value: "9" },
    })

    expect(
      screen.getByRole("button", { name: "Filtrelenenlerin tümünü seç (2)" })
    ).toBeInTheDocument()
    fireEvent.click(
      screen.getByRole("button", { name: "Filtrelenenlerin tümünü seç (2)" })
    )
    // 10. sınıf adayı filtre dışında; seçim yalnız görünen 2 adayı aldı.
    expect(screen.getByText(/Aday seçimi \(2 seçili\)/)).toBeInTheDocument()
    expect(screen.queryByText(/M10-ILK-001/)).not.toBeInTheDocument()
  })

  it("ders/sınıf filtresi etkinken sunucu filtre kapsamı için uyarı görünür", () => {
    renderPanel([eligibleRow()])

    expect(
      screen.queryByText(/Ders\/sınıf filtresi etkin/)
    ).not.toBeInTheDocument()

    fireEvent.change(screen.getByLabelText("Ders filtresi"), {
      target: { value: "Matematik" },
    })
    expect(screen.getByText(/Ders\/sınıf filtresi etkin/)).toBeInTheDocument()
  })
})
