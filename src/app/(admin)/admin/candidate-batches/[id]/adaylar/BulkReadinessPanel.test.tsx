/**
 * AK-BULK-READINESS-01 — Adaptör paneli testleri.
 *
 * Kanıtlar:
 * - İlk render YAZMAZ (aksiyon çağrılmaz); tek düğme "Değerlendirmeyi Başlat".
 * - Panelde hiçbir onay/karar/kasa düğmesi yoktur (toplu onayla karışmaz).
 * - Gönderim `evaluateBulkReadinessAction`'a batchId + candidateIds taşır.
 * - Sonuçta her aday ayrı satırda, blocker gerekçesiyle görünür.
 */

import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

const actionMock = vi.hoisted(() => vi.fn())

vi.mock("./bulk-readiness-actions", () => ({
  evaluateBulkReadinessAction: actionMock,
}))

import BulkReadinessPanel from "./BulkReadinessPanel"

const BATCH_ID = "4723d8fa-20b5-469d-a50b-344033d6b16a"
const ID_A = "11111111-2222-4333-8444-555555555555"
const ID_B = "22222222-2222-4333-8444-555555555555"

beforeEach(() => {
  actionMock.mockReset()
})

describe("BulkReadinessPanel", () => {
  it("aday yoksa değerlendirme düğmesi yoktur", () => {
    render(<BulkReadinessPanel batchId={BATCH_ID} candidateIds={[]} />)
    expect(
      screen.queryByRole("button", { name: /değerlendirmeyi başlat/i })
    ).toBeNull()
  })

  it("ilk render yazmaz; yalnız başlat düğmesi vardır, onay/kasa düğmesi YOKTUR", () => {
    render(<BulkReadinessPanel batchId={BATCH_ID} candidateIds={[ID_A, ID_B]} />)
    expect(actionMock).not.toHaveBeenCalled()
    expect(
      screen.getByRole("button", { name: /değerlendirmeyi başlat/i })
    ).toBeDefined()
    for (const forbidden of [/onayla/i, /promote/i, /kasa/i, /yayınla/i]) {
      expect(screen.queryByRole("button", { name: forbidden })).toBeNull()
    }
  })

  it("başlat, batchId ve aday kimlikleriyle tek sunucu çağrısı yapar", async () => {
    actionMock.mockResolvedValue({
      ok: true,
      evaluatedCount: 2,
      failedCount: 0,
      rejectedCount: 0,
      readyCount: 1,
      results: [
        {
          stagingQuestionId: ID_A,
          candidatePosition: 1,
          status: "evaluated",
          readinessStatus: "ready_for_human_review",
          readinessScore: 1,
          blockers: [],
          message: "Tüm kapılar doğrulandı; yönetici onayı bekliyor.",
        },
        {
          stagingQuestionId: ID_B,
          candidatePosition: 2,
          status: "evaluated",
          readinessStatus: "human_review_required",
          readinessScore: 0.8,
          blockers: ["originality_verification_not_passed"],
          message: "Bekleyen kapı/insan denetimi var; bu bir hata değildir.",
        },
      ],
      message: "Değerlendirme tamamlandı: 2 aday işlendi, 1 aday onaya hazır.",
    })
    render(
      <BulkReadinessPanel
        batchId={BATCH_ID}
        candidateIds={[ID_A, ID_B]}
        labels={{ [ID_A]: "M9-ILK-001", [ID_B]: "M9-ILK-002" }}
      />
    )
    await userEvent.click(
      screen.getByRole("button", { name: /değerlendirmeyi başlat/i })
    )
    await waitFor(() => expect(actionMock).toHaveBeenCalledTimes(1))
    const sent = actionMock.mock.calls[0]![0] as FormData
    expect(sent.get("batchId")).toBe(BATCH_ID)
    expect(sent.getAll("candidateIds")).toEqual([ID_A, ID_B])

    // Aday bazlı sonuçlar ayrı ayrı görünür (metin düğümleri bölünmüş
    // olabileceğinden regex eşleştirici kullanılır)
    expect(await screen.findByText(/M9-ILK-001/)).toBeDefined()
    expect(screen.getByText(/M9-ILK-002/)).toBeDefined()
    expect(screen.getByText(/Onaya hazır/)).toBeDefined()
    expect(screen.getByText(/İnsan denetimi bekliyor/)).toBeDefined()
    expect(
      screen.getByText(/originality_verification_not_passed/)
    ).toBeDefined()
  })
})
