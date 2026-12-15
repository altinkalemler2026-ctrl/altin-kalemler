// @vitest-environment node
/**
 * WP-07 — kapı hata eşleme testleri.
 *
 * Sözleşmeler:
 * - DB hata desenleri tanımlı Türkçe mesaja eşlenir (ham mesaj UI'a gitmez).
 * - "already exists" mükerrer koruması açık mesaj verir; sessiz başarı YOK.
 * - Bilinmeyen hata genel metne düşer; ASLA başarı görünümü üretmez.
 */

import { describe, expect, it } from "vitest"

import {
  classifyGateRpcError,
  gateFormErrorMessage,
  mapGateRpcError,
} from "@/lib/admin/gate-verification-errors"

describe("gateFormErrorMessage", () => {
  it("her hata kodunun Türkçe metni vardır", () => {
    const codes = [
      "answerInvalid",
      "confidenceInvalid",
      "secondsInvalid",
      "scoreInvalid",
      "riskLevelInvalid",
      "similarityTypeInvalid",
      "gradeInvalid",
      "subjectInvalid",
      "reviewDecisionInvalid",
      "typeInvalid",
      "missingField",
    ] as const
    for (const code of codes) {
      expect(gateFormErrorMessage(code).length).toBeGreaterThan(5)
    }
  })
})

describe("classifyGateRpcError", () => {
  it("168 bağımsızlık tetiği → independenceViolation", () => {
    expect(classifyGateRpcError("reviewer_independence_violation")).toBe(
      "independenceViolation"
    )
  })

  it("'Solver 1 result already exists.' → alreadySubmitted", () => {
    expect(classifyGateRpcError("Solver 1 result already exists.")).toBe("alreadySubmitted")
  })

  it("'Answer verification run is already finalized.' → alreadyFinalized", () => {
    expect(
      classifyGateRpcError("Answer verification run is already finalized.")
    ).toBe("alreadyFinalized")
  })

  it("sıra hatası → orderViolation", () => {
    expect(
      classifyGateRpcError("Solver 1 must finish before solver 2 result can be finalized.")
    ).toBe("orderViolation")
  })

  it("yetki hatası → forbidden", () => {
    expect(classifyGateRpcError("AI management or question approval permission required.")).toBe(
      "forbidden"
    )
  })

  it("run bulunamadı → runNotFound", () => {
    expect(classifyGateRpcError("Answer verification run not found.")).toBe("runNotFound")
  })

  it("bilinmeyen hata → null (genel metne düşer)", () => {
    expect(classifyGateRpcError("connection reset by peer")).toBeNull()
  })
})

describe("mapGateRpcError", () => {
  it("bağımsızlık ihlali açık Türkçe mesaj üretir; ham kod taşınmaz", () => {
    const message = mapGateRpcError("reviewer_independence_violation")
    expect(message).toContain("Aynı kişi")
    expect(message).toContain("İlk geçerli gönderim korundu")
    expect(message).not.toContain("reviewer_independence_violation")
  })

  it("mükerrer gönderim açık Türkçe mesaj üretir", () => {
    const message = mapGateRpcError("Solver 2 result already exists.")
    expect(message).toContain("zaten kayıtlı")
    expect(message).not.toContain("exists")
  })

  it("bilinmeyen hata genel Türkçe mesaja düşer; DB mesajı taşınmaz", () => {
    const message = mapGateRpcError("pg_some_internal_error complete details")
    expect(message).toContain("tamamlanamadı")
    expect(message).not.toContain("pg_some_internal_error")
  })
})
