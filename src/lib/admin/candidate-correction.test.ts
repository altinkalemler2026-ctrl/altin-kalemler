import { describe, expect, it } from "vitest"

import {
  CORRECTION_STATUS_LABELS,
  buildCorrectionCardPayload,
  correctionAcceptanceFlash,
  correctionCeoLine,
  correctionCloseFlash,
  correctionErrorMessage,
  correctionFlashMessage,
  mapCorrectionRow,
} from "./candidate-correction"

describe("mapCorrectionRow", () => {
  it("recorded satırını beyaz-liste alanlarıyla eşler", () => {
    const view = mapCorrectionRow({
      id: "11111111-1111-4111-8111-111111111111",
      status: "recorded",
      note: "paranter → parantez",
      content_version: "ca403aef77171e0c",
      created_at: "2026-12-03T09:00:00Z",
      ceo_card_task_id: "ALT-13",
      ceo_dispatch_ref: {},
      ceo_reason: "Görevli ajan çağrılamıyor (durum: paused).",
      teacher_response: null,
    })
    expect(view).not.toBeNull()
    expect(view?.status).toBe("recorded")
    expect(view?.ceoDispatchTaskId).toBeNull()
    expect(view?.teacherResponse).toBeNull()
  })

  it("bilinmeyen status satırını eler (fail-closed)", () => {
    expect(mapCorrectionRow({ id: "x", status: "kapali" })).toBeNull()
    expect(mapCorrectionRow({ status: "recorded" })).toBeNull()
  })

  it("önerilen ifade yoksa öğretmen yanıtını yok sayar", () => {
    const view = mapCorrectionRow({
      id: "22222222-2222-4222-8222-222222222222",
      status: "answered",
      note: "not",
      teacher_response: { proposed_phrase: "   ", teacher_note: "x" },
    })
    expect(view?.teacherResponse).toBeNull()
  })

  it("accepted satırını uygulanan ifade ve yeni sürümle eşler", () => {
    const view = mapCorrectionRow({
      id: "33333333-3333-4333-8333-333333333333",
      status: "accepted",
      note: "paranter → parantez",
      content_version: "22f81b67a3b3305e",
      accepted_at: "2026-12-03T13:00:00Z",
      accepted_by: "44444444-4444-4444-8444-444444444444",
      applied_content_version: "aaaaaaaaaaaaaaaa",
      applied_original_phrase: "paranter içindeki",
      applied_proposed_phrase: "parantez içindeki",
      teacher_response: { proposed_phrase: "parantez içindeki" },
    })
    expect(view?.status).toBe("accepted")
    expect(view?.appliedContentVersion).toBe("aaaaaaaaaaaaaaaa")
    expect(view?.appliedOriginalPhrase).toBe("paranter içindeki")
    expect(view?.appliedProposedPhrase).toBe("parantez içindeki")
  })

  it("mükerrer kapatma satırını gerekçesiyle eşler", () => {
    const view = mapCorrectionRow({
      id: "55555555-5555-4555-8555-555555555555",
      status: "closed_duplicate",
      note: "aynı düzeltme",
      closed_at: "2026-12-03T13:00:00Z",
      closed_reason: "Aynı içerik sürümü ve aynı düzeltme.",
    })
    expect(view?.status).toBe("closed_duplicate")
    expect(view?.closedReason).toBe("Aynı içerik sürümü ve aynı düzeltme.")
  })
})

describe("CORRECTION_STATUS_LABELS / correctionFlashMessage", () => {
  it("recorded mesajı sözleşme metniyle birebir aynıdır", () => {
    expect(CORRECTION_STATUS_LABELS.recorded).toBe(
      "Düzeltme isteği kaydedildi · CEO engeli nedeniyle öğretmene henüz gönderilmedi",
    )
    expect(correctionFlashMessage({ status: "recorded" })).toBe(
      CORRECTION_STATUS_LABELS.recorded,
    )
  })

  it("tekrar denemesi ikinci isteğin açılmadığını söyler", () => {
    expect(correctionFlashMessage({ already: true })).toContain(
      "ikinci istek veya görev açılmadı",
    )
  })

  it("dispatched mesajı gerçek görev kimliğini taşır", () => {
    expect(correctionFlashMessage({ status: "dispatched", taskLabel: "ALT-21" })).toContain(
      "Görev: ALT-21",
    )
  })

  it("dispatched olup görev kimliği olmayan sonuç recorded mesajına düşer", () => {
    expect(correctionFlashMessage({ status: "dispatched", taskLabel: null })).toBe(
      CORRECTION_STATUS_LABELS.recorded,
    )
  })

  it("gecikmiş aynı gönderim tekrarı yeni istek açılmadığını söyler", () => {
    expect(
      correctionFlashMessage({
        already: true,
        repeatOfSubmission: true,
        status: "answered",
      }),
    ).toContain("Aynı gönderim tekrarı mevcut isteğe bağlandı")
  })

  it("kabul flash'ı yeni içerik sürümünü taşır", () => {
    expect(
      correctionAcceptanceFlash({
        already: false,
        appliedContentVersion: "aaaaaaaaaaaaaaaa",
      }),
    ).toContain("Yeni içerik sürümü: aaaaaaaaaaaaaaaa")
  })

  it("mükerrer kapatma flash'ı ilk isteğin korunduğunu söyler", () => {
    expect(correctionCloseFlash({ already: false })).toContain(
      "ilk istek ve öğretmen yanıtı korunuyor",
    )
  })
})

describe("correctionCeoLine", () => {
  it("dispatched satırı kart ve gerçek görev kimliğini gösterir", () => {
    const line = correctionCeoLine({
      id: "3",
      status: "dispatched",
      note: "",
      contentVersion: null,
      createdAt: null,
      ceoCardTaskId: "ALT-13",
      ceoDispatchTaskId: "9b146756-cde7-4299-b47e-2d7a3de7140c",
      ceoDispatchTaskKey: "ALT-21",
      ceoReason: null,
      teacherResponse: null,
      acceptedAt: null,
      acceptedBy: null,
      appliedContentVersion: null,
      appliedOriginalPhrase: null,
      appliedProposedPhrase: null,
      closedAt: null,
      closedReason: null,
    })
    expect(line).toBe("CEO kartı: ALT-13 · Görev: ALT-21")
  })

  it("dispatched satırında görev anahtarı boşsa gerçek görev kimliğini gösterir", () => {
    const line = correctionCeoLine({
      id: "5",
      status: "dispatched",
      note: "",
      contentVersion: null,
      createdAt: null,
      ceoCardTaskId: "1be7c279-cee3-4192-b7e5-5d914e315f61",
      ceoDispatchTaskId: "a6ce2904-36cd-471d-ac7d-86d3d96e0b97",
      ceoDispatchTaskKey: "",
      ceoReason: null,
      teacherResponse: null,
      acceptedAt: null,
      acceptedBy: null,
      appliedContentVersion: null,
      appliedOriginalPhrase: null,
      appliedProposedPhrase: null,
      closedAt: null,
      closedReason: null,
    })
    expect(line).toBe(
      "CEO kartı: 1be7c279-cee3-4192-b7e5-5d914e315f61 · Görev: a6ce2904-36cd-471d-ac7d-86d3d96e0b97",
    )
  })

  it("recorded satırı son doğrulanan adımı gerekçeyle gösterir", () => {
    const line = correctionCeoLine({
      id: "4",
      status: "recorded",
      note: "",
      contentVersion: null,
      createdAt: null,
      ceoCardTaskId: "ALT-13",
      ceoDispatchTaskId: null,
      ceoDispatchTaskKey: null,
      ceoReason: "CEO kartı durumu: blocked",
      teacherResponse: null,
      acceptedAt: null,
      acceptedBy: null,
      appliedContentVersion: null,
      appliedOriginalPhrase: null,
      appliedProposedPhrase: null,
      closedAt: null,
      closedReason: null,
    })
    expect(line).toContain("Son doğrulanan adım")
    expect(line).toContain("blocked")
  })
})

describe("correctionErrorMessage", () => {
  it("RPC hata kodlarını Türkçe mesaja çevirir", () => {
    expect(correctionErrorMessage("duzeltme_notu_cok_kisa")).toContain("en az 5 karakter")
    expect(correctionErrorMessage("aday_karari_kapanmis")).toContain("karar zinciri kapalı")
  })
  it("bilinmeyen hatayı genel mesaja düşürür", () => {
    expect(correctionErrorMessage("hest-kod")).toBe(
      "Düzeltme isteği kaydedilemedi. Lütfen yeniden deneyin.",
    )
  })
})

describe("buildCorrectionCardPayload", () => {
  it("görev metni istek, aday, talep, içerik sürümü ve yanıt sözleşmesini içerir", () => {
    const { title, description } = buildCorrectionCardPayload({
      correctionRequestId: "44444444-4444-4444-8444-444444444444",
      candidateCode: "QA-PILOT-M9-K06-002",
      stagingQuestionId: "bf9cf1eb-37c4-44af-8041-0fa770b05050",
      generationRequestId: "c75aacf3-31fa-4ef8-aa6d-e8dd849bbd3f",
      contentVersion: "ca403aef77171e0c",
      note: "Çözüm gerekçesinde paranter sözcüğünü parantez olarak düzelt.",
    })
    expect(title).toContain("QA-PILOT-M9-K06-002")
    expect(description).toContain("bf9cf1eb-37c4-44af-8041-0fa770b05050")
    expect(description).toContain("c75aacf3-31fa-4ef8-aa6d-e8dd849bbd3f")
    expect(description).toContain("ca403aef77171e0c")
    expect(description).toContain("paranter")
    expect(description).toContain("kabul/ret kararı OPERATÖRDE")
  })
})
