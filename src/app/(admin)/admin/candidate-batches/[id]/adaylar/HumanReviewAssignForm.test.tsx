/**
 * AK-BULK-REVIEW-01 — Görev atama formu testleri.
 *
 * Kanıtlar:
 * - İlk render YAZMAZ; tek yazma düğmesi "Seçili Görevleri Ata"dır.
 * - Formda DEĞERLENDİRME alanı yoktur (süre/skor/benzerlik girişleri,
 *   "Gönderimi KayDet", onay/kasa düğmeleri) — bu panel yalnız atar.
 * - Gönderim taskKeys + assigneeId + batchId taşır; sonuç aday bazında,
 *   bağımsızlık gerekçesiyle görünür.
 * - Satır yoksa yazma düğmesi hiç render edilmez.
 */

import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

const actionMock = vi.hoisted(() => vi.fn())

vi.mock("./human-review-actions", () => ({
  assignHumanReviewTasksAction: actionMock,
}))

import HumanReviewAssignForm from "./HumanReviewAssignForm"

const BATCH_ID = "4723d8fa-20b5-469d-a50b-344033d6b16a"
const UUID_A = "11111111-2222-4333-8444-555555555555"
const REVIEWER_1 = "aaaaaaaa-1111-4111-8111-111111111111"

const rows = [
  {
    taskKey: `${UUID_A}|solve_time|1`,
    label: "M9-ILK-001",
    gateLabel: "Çözüm Süresi",
    slotLabel: "1. bağımsız gözden geçiren",
    assignedTo: null,
  },
  {
    taskKey: `${UUID_A}|originality|2`,
    label: "M9-ILK-001",
    gateLabel: "Özgünlük ve Telif",
    slotLabel: "2. bağımsız gözden geçiren",
    assignedTo: "İnceleyici İki",
  },
]

beforeEach(() => {
  actionMock.mockReset()
})

describe("HumanReviewAssignForm", () => {
  it("açık görev yoksa yazma düğmesi yoktur", () => {
    render(
      <HumanReviewAssignForm batchId={BATCH_ID} reviewers={[]} rows={[]} />
    )
    expect(
      screen.queryByRole("button", { name: /seçili görevleri ata/i })
    ).toBeNull()
  })

  it("ilk render yazmaz; değerlendirme/onay/kasa düğmesi ve süre-skor girişi YOKTUR", () => {
    render(
      <HumanReviewAssignForm
        batchId={BATCH_ID}
        reviewers={[{ assigneeId: REVIEWER_1, assigneeName: "İnceleyici Bir" }]}
        rows={rows}
      />
    )
    expect(actionMock).not.toHaveBeenCalled()
    expect(
      screen.getByRole("button", { name: /seçili görevleri ata/i })
    ).toBeDefined()
    for (const forbidden of [
      /gönderimi kaydet/i,
      /onayla/i,
      /kasa/i,
      /değerlendirmeyi/i,
    ]) {
      expect(screen.queryByRole("button", { name: forbidden })).toBeNull()
    }
    // Süre/özgünlük GİRİŞ alanları bu formda yoktur (number input yok)
    expect(document.querySelectorAll("input[type=number]")).toHaveLength(0)
    expect(
      screen.queryByLabelText(/okuma \(sn\)/i)
    ).toBeNull()
    expect(
      screen.queryByLabelText(/özgünlük skoru/i)
    ).toBeNull()
  })

  it("görev seçimi + inceleyiciyle tek sunucu çağrısı; bağımsızlık gerekçesi görünür", async () => {
    actionMock.mockResolvedValue({
      ok: false,
      assignedCount: 1,
      reassignedCount: 0,
      alreadyAssignedCount: 0,
      rejectedCount: 1,
      results: [
        {
          stagingQuestionId: UUID_A,
          gateKey: "solve_time",
          reviewerNumber: 1,
          status: "assigned",
          message: "Atandı",
        },
        {
          stagingQuestionId: UUID_A,
          gateKey: "originality",
          reviewerNumber: 2,
          status: "rejected",
          message:
            "Aynı kişi bu sorunun diğer inceleme slotuna atanmış — bağımsızlık kuralı.",
        },
      ],
      message: "Atama kısmi sonuçlandı: aday bazındaki gerekçeleri inceleyin.",
    })

    render(
      <HumanReviewAssignForm
        batchId={BATCH_ID}
        reviewers={[{ assigneeId: REVIEWER_1, assigneeName: "İnceleyici Bir" }]}
        rows={rows}
      />
    )

    const boxes = document.querySelectorAll<HTMLInputElement>("input[type=checkbox]")
    expect(boxes).toHaveLength(2)
    await userEvent.click(boxes[0] as HTMLInputElement)
    await userEvent.selectOptions(
      screen.getByRole("combobox"),
      REVIEWER_1
    )
    await userEvent.click(
      screen.getByRole("button", { name: /seçili görevleri ata/i })
    )

    await waitFor(() => expect(actionMock).toHaveBeenCalledTimes(1))
    const sent = actionMock.mock.calls[0]?.[0] as FormData
    expect(sent.get("batchId")).toBe(BATCH_ID)
    expect(sent.get("assigneeId")).toBe(REVIEWER_1)
    expect(sent.getAll("taskKeys")).toEqual([`${UUID_A}|solve_time|1`])

    expect(
      await screen.findByText(/diğer inceleme slotuna atanmış/i)
    ).toBeDefined()
  })
})
