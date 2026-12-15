// @vitest-environment node
/**
 * WP-07 — kapı iş akışı yardımcı testleri (saf mantık; DB yok, fixture yok).
 *
 * Sözleşmeler:
 * - Kapı adımı yalnız gerçek run alanlarından türetilir; alan yoksa
 *   "not_started"dir (tahmin üretilmez).
 * - İnsan kararı doluysa adım "human_decided"; kırmızı durum 'rejected'.
 * - Form ayrıştırıcıları migration 033–037 zorunlu alanlarını doğrular:
 *   geçersiz şık, güven aralığı dışı, negatif süre, aralık dışı skor,
 *   tanımsız benzerlik türü/risk seviyesi, bozuk UUID RPC'ye gitmez.
 */

import { describe, expect, it } from "vitest"

import type { CandidateRecord } from "@/lib/admin/candidate-batches"
import { mapCandidateGateRun } from "@/lib/admin/candidate-batches"
import {
  currentGateNeeds,
  deriveGateStep,
  GATE_REVIEW_DECISIONS,
  readinessFreshness,
  parseAnswerSubmitForm,
  parseCurriculumSubmitForm,
  parseGateReviewForm,
  parseOriginalitySubmitForm,
  parseQualitySubmitForm,
  parseSolveTimeSubmitForm,
  readinessSummary,
  COPYRIGHT_RISK_LEVELS,
  SIMILARITY_TYPES,
} from "@/lib/admin/gate-verification"

const STAGING_ID = "11111111-2222-4333-8444-555555555555"
const ANOTHER_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"

function candidateWithGate(
  fields: Array<{ key: string; value: string | number | boolean | string[] | null }> | null,
  gate: "answer" | "curriculum" | "solveTime" | "originality" | "quality" = "answer"
): CandidateRecord {
  const run = fields ? { fields } : null
  return {
    candidateIndex: 0,
    clientQuestionId: null,
    validationStatus: "valid",
    validationErrors: [],
    validationWarnings: [],
    stagingQuestionId: STAGING_ID,
    preview: null,
    validationResults: [],
    reviewQueue: [],
    gates: {
      answerVerification: gate === "answer" ? run : null,
      curriculumFit: gate === "curriculum" ? run : null,
      solveTimeVerification: gate === "solveTime" ? run : null,
      originalityVerification: gate === "originality" ? run : null,
      questionQuality: gate === "quality" ? run : null,
      readiness: null,
      finalReview: null,
    },
  }
}

type GateFields = Array<{
  key: string
  value: string | number | boolean | string[] | null
}>

type GateName = "answer" | "curriculum" | "solveTime" | "originality" | "quality"

function candidateWithGates(
  gates: Partial<Record<GateName, GateFields>>,
  readiness: GateFields | null = null
): CandidateRecord {
  const base = candidateWithGate(null)
  const run = (fields: GateFields | undefined) => (fields ? { fields } : null)
  return {
    ...base,
    gates: {
      ...base.gates,
      answerVerification: run(gates.answer),
      curriculumFit: run(gates.curriculum),
      solveTimeVerification: run(gates.solveTime),
      originalityVerification: run(gates.originality),
      questionQuality: run(gates.quality),
      readiness: readiness ? { fields: readiness } : null,
    },
  }
}

const VERIFIED: GateFields = [{ key: "consensus_status", value: "verified" }]
const VERIFIED_STATUS: GateFields = [{ key: "status", value: "verified" }]

function form(fields: Record<string, string>): FormData {
  const data = new FormData()
  for (const [key, value] of Object.entries(fields)) data.set(key, value)
  return data
}

describe("deriveGateStep", () => {
  it("run satırı yoksa not_started döner (tahmin yok)", () => {
    const candidate = candidateWithGate(null)
    expect(deriveGateStep(candidate, "answer")).toBe("not_started")
  })

  it("waiting_solver_1 → solver_1; waiting_solver_2 → solver_2", () => {
    expect(
      deriveGateStep(
        candidateWithGate([{ key: "consensus_status", value: "waiting_solver_1" }]),
        "answer"
      )
    ).toBe("solver_1")
    expect(
      deriveGateStep(
        candidateWithGate([{ key: "consensus_status", value: "waiting_solver_2" }]),
        "answer"
      )
    ).toBe("solver_2")
  })

  it("reviewer kapıları waiting_reviewer_1/2 adımlarını taşır", () => {
    expect(
      deriveGateStep(
        candidateWithGate([{ key: "status", value: "waiting_reviewer_1" }], "quality"),
        "quality"
      )
    ).toBe("reviewer_1")
    expect(
      deriveGateStep(
        candidateWithGate([{ key: "status", value: "waiting_reviewer_2" }], "curriculum"),
        "curriculum"
      )
    ).toBe("reviewer_2")
  })

  it("solveTime/originality: waiting_reviewer_2 → reviewer_2, verified → verified", () => {
    const solveWaiting = candidateWithGate(
      [{ key: "status", value: "waiting_reviewer_2" }],
      "solveTime"
    )
    const originalityWaiting = candidateWithGate(
      [{ key: "status", value: "waiting_reviewer_2" }],
      "originality"
    )
    expect(deriveGateStep(solveWaiting, "solveTime")).toBe("reviewer_2")
    expect(deriveGateStep(originalityWaiting, "originality")).toBe("reviewer_2")

    expect(
      deriveGateStep(candidateWithGate(VERIFIED_STATUS, "solveTime"), "solveTime")
    ).toBe("verified")
    expect(
      deriveGateStep(
        candidateWithGate(VERIFIED_STATUS, "originality"),
        "originality"
      )
    ).toBe("verified")
  })

  it("verified gerçek kapı sonucunu taşır", () => {
    expect(
      deriveGateStep(
        candidateWithGate([{ key: "consensus_status", value: "verified" }]),
        "answer"
      )
    ).toBe("verified")
  })

  it("needs_human_review → human_review; karar kaydedildiyse human_decided", () => {
    expect(
      deriveGateStep(
        candidateWithGate([
          { key: "consensus_status", value: "solver_disagreement" },
        ]),
        "answer"
      )
    ).toBe("human_review")
  })

  it("human_decision doluysa adım human_decided", () => {
    const candidate = candidateWithGate([
      { key: "consensus_status", value: "answer_mismatch" },
      { key: "human_decision", value: "correct_answer_changed" },
    ])
    expect(deriveGateStep(candidate, "answer")).toBe("human_decided")
  })

  it("rejected kapı reddedildi durumunu taşır", () => {
    expect(
      deriveGateStep(
        candidateWithGate([{ key: "consensus_status", value: "rejected" }]),
        "answer"
      )
    ).toBe("rejected")
  })
})

describe("readinessSummary", () => {
  it("run yoksa null özet döner", () => {
    expect(readinessSummary(null)).toEqual({ status: null, score: null, blockers: [] })
  })

  it("gerçek run alanlarını taşır", () => {
    const candidate: CandidateRecord = {
      ...candidateWithGate(null),
      gates: {
        ...candidateWithGate(null).gates,
        readiness: {
          fields: [
            { key: "readiness_status", value: "not_ready" },
            { key: "readiness_score", value: 0 },
            { key: "blocking_reasons", value: ["answer_verification_passed=false"] },
          ],
        },
      },
    }
    const summary = readinessSummary(candidate)
    expect(summary.status).toBe("not_ready")
    expect(summary.score).toBe(0)
    expect(summary.blockers).toEqual(["answer_verification_passed=false"])
  })

  it("gerçek DB şekli (engel NESNELERİ) panelde boş görünmez", () => {
    const base = candidateWithGate(null)
    const candidate: CandidateRecord = {
      ...base,
      gates: {
        ...base.gates,
        readiness: mapCandidateGateRun("readiness", {
          readiness_status: "human_review_required",
          readiness_score: 0.4,
          blocking_reasons: [
            {
              code: "curriculum_fit_not_passed",
              status: "topic_mismatch",
              message: "Curriculum fit verification has not passed.",
            },
          ],
        })!,
      },
    }
    const summary = readinessSummary(candidate)
    expect(summary.blockers).toEqual(["curriculum_fit_not_passed (topic_mismatch)"])
    expect(summary.blockers.length).toBeGreaterThan(0)
  })
})

describe("readinessFreshness", () => {
  it("bayat müfredat engelini ayırır ve gerçek bekleyen alanları gösterir", () => {
    // M9-ILK-001 (339d7398…): 3/5 doğrulandı; süre ve özgünlük 1. gözden
    // geçiren bekliyor; kayıtlı readiness 0.4000 müfredatı hâlâ engel sanıyor.
    const candidate = candidateWithGates(
      {
        answer: VERIFIED,
        curriculum: VERIFIED_STATUS,
        quality: VERIFIED_STATUS,
        solveTime: [{ key: "status", value: "waiting_reviewer_1" }],
        originality: [{ key: "status", value: "waiting_reviewer_1" }],
      },
      [
        { key: "readiness_status", value: "human_review_required" },
        { key: "readiness_score", value: 0.4 },
        {
          key: "blocking_reasons",
          value: [
            "curriculum_fit_not_passed (topic_mismatch)",
            "solve_time_verification_not_passed (waiting_reviewer_1)",
            "originality_verification_not_passed (waiting_reviewer_1)",
          ],
        },
      ]
    )

    const needs = currentGateNeeds(candidate)
    expect(needs.map((item) => item.title)).toEqual([
      "Çözüm Süresi",
      "Özgünlük ve Telif",
    ])
    expect(needs.every((item) => item.step === "reviewer_1")).toBe(true)
    expect(needs.map((item) => item.need)).toEqual([
      "Birinci bağımsız gözden geçiren sonucu bekleniyor.",
      "Birinci bağımsız gözden geçiren sonucu bekleniyor.",
    ])

    const freshness = readinessFreshness(candidate)
    expect(freshness.staleBlockers).toEqual([
      "curriculum_fit_not_passed (topic_mismatch)",
    ])
    expect(freshness.note).toContain("Müfredat Uyumu")
    expect(freshness.note).toContain("yeniden değerlendirin")
    expect(freshness.note).toContain("otomatik onay vermez")

    // Kayıtlı readiness run değiştirilmez; yalnızca güncelliği açıklanır.
    expect(readinessSummary(candidate).blockers).toHaveLength(3)
  })

  it("bütün kapılar geçtiyse yeniden değerlendirme ister; hazıra uyarı basmaz", () => {
    const allVerified = candidateWithGates(
      {
        answer: VERIFIED,
        curriculum: VERIFIED_STATUS,
        solveTime: VERIFIED_STATUS,
        originality: VERIFIED_STATUS,
        quality: VERIFIED_STATUS,
      },
      [
        { key: "readiness_status", value: "human_review_required" },
        { key: "readiness_score", value: 0.4 },
        { key: "blocking_reasons", value: ["curriculum_fit_not_passed"] },
      ]
    )
    const stale = readinessFreshness(allVerified)
    expect(stale.currentNeeds).toEqual([])
    expect(stale.staleBlockers).toEqual(["curriculum_fit_not_passed"])
    expect(stale.note).toContain("Müfredat Uyumu kapısı artık doğrulandı")
    expect(stale.note).toContain("otomatik onay vermez")

    const noBlockersButOldStatus = candidateWithGates(
      {
        answer: VERIFIED,
        curriculum: VERIFIED_STATUS,
        solveTime: VERIFIED_STATUS,
        originality: VERIFIED_STATUS,
        quality: VERIFIED_STATUS,
      },
      [
        { key: "readiness_status", value: "human_review_required" },
        { key: "readiness_score", value: 0.4 },
        { key: "blocking_reasons", value: [] },
      ]
    )
    expect(readinessFreshness(noBlockersButOldStatus).note).toContain(
      "Bütün doğrulama kapıları tamamlandı"
    )

    const ready = candidateWithGates(
      {
        answer: VERIFIED,
        curriculum: VERIFIED_STATUS,
        solveTime: VERIFIED_STATUS,
        originality: VERIFIED_STATUS,
        quality: VERIFIED_STATUS,
      },
      [
        { key: "readiness_status", value: "ready_for_human_review" },
        { key: "readiness_score", value: 1 },
        { key: "blocking_reasons", value: [] },
      ]
    )
    const fresh = readinessFreshness(ready)
    expect(fresh.currentNeeds).toEqual([])
    expect(fresh.staleBlockers).toEqual([])
    expect(fresh.note).toBeNull()
  })
})

describe("parseAnswerSubmitForm", () => {
  const valid = {
    batchId: ANOTHER_ID,
    stagingQuestionId: STAGING_ID,
    gate: "answer",
    solverNumber: "1",
    answer: "b",
    confidence: "0.9",
  }

  it("küçük harf şık büyük harfe normalize edilir", () => {
    const parsed = parseAnswerSubmitForm(form(valid))
    expect(parsed).toEqual({
      ok: true,
      value: {
        stagingQuestionId: STAGING_ID,
        solverNumber: 1,
        answer: "B",
        confidence: 0.9,
        providerName: null,
        modelName: null,
        promptVersion: null,
        reasoningSummary: null,
      },
    })
  })

  it("geçersiz şık reddedilir", () => {
    expect(parseAnswerSubmitForm(form({ ...valid, answer: "F" }))).toEqual({
      ok: false,
      error: "answerInvalid",
    })
  })

  it("confidence aralık dışıysa reddedilir", () => {
    expect(parseAnswerSubmitForm(form({ ...valid, confidence: "1.2" }))).toEqual({
      ok: false,
      error: "scoreInvalid",
    })
  })

  it("solver numarası 1/2 dışındaysa reddedilir", () => {
    expect(parseAnswerSubmitForm(form({ ...valid, solverNumber: "3" }))).toEqual({
      ok: false,
      error: "missingField",
    })
  })

  it("geçersiz staging kimliği reddedilir", () => {
    expect(parseAnswerSubmitForm(form({ ...valid, stagingQuestionId: "not-uuid" }))).toEqual({
      ok: false,
      error: "missingField",
    })
  })
})

describe("parseCurriculumSubmitForm", () => {
  const valid = {
    stagingQuestionId: STAGING_ID,
    gate: "curriculum",
    reviewerNumber: "2",
    suggestedGradeLevel: "10",
    suggestedSubjectId: ANOTHER_ID,
    confidence: "0.95",
  }

  it("geçerli girdi ayrıştırılır; boş opsiyoneller null olur", () => {
    const parsed = parseCurriculumSubmitForm(form(valid))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.value.reviewerNumber).toBe(2)
      expect(parsed.value.suggestedGradeLevel).toBe(10)
      expect(parsed.value.suggestedTopicId).toBeNull()
      expect(parsed.value.prerequisiteViolation).toBe(false)
    }
  })

  it("sınıf 1–12 dışındaysa reddedilir", () => {
    expect(parseCurriculumSubmitForm(form({ ...valid, suggestedGradeLevel: "13" }))).toEqual({
      ok: false,
      error: "gradeInvalid",
    })
  })

  it("ders kimliği UUID değilse reddedilir", () => {
    expect(parseCurriculumSubmitForm(form({ ...valid, suggestedSubjectId: "x" }))).toEqual({
      ok: false,
      error: "subjectInvalid",
    })
  })

  it("opsiyonel konu kimliği bozuksa reddedilir", () => {
    expect(parseCurriculumSubmitForm(form({ ...valid, suggestedTopicId: "broken" }))).toEqual({
      ok: false,
      error: "subjectInvalid",
    })
  })
})

describe("parseSolveTimeSubmitForm", () => {
  const valid = {
    stagingQuestionId: STAGING_ID,
    gate: "solveTime",
    reviewerNumber: "1",
    readingSeconds: "30",
    reasoningSeconds: "60",
    visualAnalysisSeconds: "0",
    calculationSeconds: "90",
    otherSeconds: "0",
    recommendedRaceLimitSeconds: "180",
    confidence: "0.9",
  }

  it("5 süre bileşeni + limit + güven ayrıştırılır", () => {
    const parsed = parseSolveTimeSubmitForm(form(valid))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.value.recommendedRaceLimitSeconds).toBe(180)
      expect(parsed.value.visualAnalysisSeconds).toBe(0)
    }
  })

  it("eksik süre bileşeni reddedilir (migration 035 zorunlu)", () => {
    expect(parseSolveTimeSubmitForm(form({ ...valid, calculationSeconds: "" }))).toEqual({
      ok: false,
      error: "missingField",
    })
  })

  it("ondalıklı süre reddedilir", () => {
    expect(parseSolveTimeSubmitForm(form({ ...valid, readingSeconds: "30.5" }))).toEqual({
      ok: false,
      error: "secondsInvalid",
    })
  })
})

describe("parseOriginalitySubmitForm", () => {
  const valid = {
    stagingQuestionId: STAGING_ID,
    gate: "originality",
    reviewerNumber: "2",
    originalityScore: "0.95",
    exactSimilarityScore: "0",
    textSimilarityScore: "0.1",
    semanticSimilarityScore: "0.1",
    structuralSimilarityScore: "0",
    conceptSimilarityScore: "0",
    solutionPathSimilarityScore: "0",
    highestSimilarityType: "text",
    copyrightRiskLevel: "low",
    confidence: "0.9",
  }

  it("geçerli girdi ayrıştırılır", () => {
    const parsed = parseOriginalitySubmitForm(form(valid))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.value.highestSimilarityType).toBe("text")
      expect(parsed.value.copyrightRiskLevel).toBe("low")
    }
  })

  it("tanımsız benzerlik türü reddedilir", () => {
    expect(parseOriginalitySubmitForm(form({ ...valid, highestSimilarityType: "other" }))).toEqual({
      ok: false,
      error: "similarityTypeInvalid",
    })
  })

  it("tanımsız telif risk seviyesi reddedilir", () => {
    expect(parseOriginalitySubmitForm(form({ ...valid, copyrightRiskLevel: "critical" }))).toEqual({
      ok: false,
      error: "riskLevelInvalid",
    })
  })

  it("CHECK listesiyle aynı küme export edilir", () => {
    expect([...SIMILARITY_TYPES]).toEqual([
      "exact",
      "text",
      "semantic",
      "structure",
      "concept",
      "solution_path",
    ])
    expect([...COPYRIGHT_RISK_LEVELS]).toEqual(["unknown", "low", "medium", "high", "blocked"])
  })
})

describe("parseQualitySubmitForm", () => {
  const valid = {
    stagingQuestionId: STAGING_ID,
    gate: "quality",
    reviewerNumber: "1",
    languageScore: "0.9",
    scientificAccuracyScore: "1",
    clarityScore: "0.85",
    optionQualityScore: "0.9",
    ageGradeLanguageScore: "0.9",
    overallQualityScore: "0.85",
    confidence: "0.9",
  }

  it("geçerli girdi ayrıştırılır; risk bayrakları varsayılan kapalı", () => {
    const parsed = parseQualitySubmitForm(form(valid))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.value.overallQualityScore).toBe(0.85)
      expect(parsed.value.ambiguousWording).toBe(false)
    }
  })

  it("skor aralık dışıysa reddedilir", () => {
    expect(parseQualitySubmitForm(form({ ...valid, clarityScore: "1.1" }))).toEqual({
      ok: false,
      error: "scoreInvalid",
    })
  })

  it("risk bayrağı işaretli girdi taşınır", () => {
    const data = form(valid)
    data.set("noCorrectAnswerRisk", "on")
    const parsed = parseQualitySubmitForm(data)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.value.noCorrectAnswerRisk).toBe(true)
    }
  })
})

describe("parseGateReviewForm", () => {
  it("cevap kapısı kararı + düzeltme şıkkı ayrıştırılır", () => {
    const parsed = parseGateReviewForm(
      form({
        stagingQuestionId: STAGING_ID,
        gate: "answer",
        decision: "correct_answer_changed",
        finalAnswer: "c",
      })
    )
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.value.decision).toBe("correct_answer_changed")
      expect(parsed.value.finalAnswer).toBe("C")
      expect(parsed.value.overrideTotalSeconds).toBeNull()
    }
  })

  it("tanımsız karar reddedilir", () => {
    expect(
      parseGateReviewForm(
        form({ stagingQuestionId: STAGING_ID, gate: "answer", decision: "auto_approve" })
      )
    ).toEqual({ ok: false, error: "reviewDecisionInvalid" })
  })

  it("tanımsız kapı reddedilir", () => {
    expect(
      parseGateReviewForm(
        form({ stagingQuestionId: STAGING_ID, gate: "readiness", decision: "approve" })
      )
    ).toEqual({ ok: false, error: "typeInvalid" })
  })

  it("süre override değerleri yalnız solveTime kapısında taşınır", () => {
    const parsed = parseGateReviewForm(
      form({
        stagingQuestionId: STAGING_ID,
        gate: "solveTime",
        decision: "override_time",
        overrideTotalSeconds: "145",
        overrideRaceLimitSeconds: "200",
      })
    )
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.value.overrideTotalSeconds).toBe(145)
      expect(parsed.value.overrideRaceLimitSeconds).toBe(200)
    }
  })

  it("her kapının karar sözcük dağarcığı migration sözleşmesiyle aynıdır", () => {
    expect(GATE_REVIEW_DECISIONS.answer.map((d) => d.value)).toEqual([
      "approve",
      "correct_answer_changed",
      "reject_question",
    ])
    expect(GATE_REVIEW_DECISIONS.curriculum.map((d) => d.value)).toEqual([
      "approve",
      "correct_classification",
      "reject_question",
    ])
    expect(GATE_REVIEW_DECISIONS.solveTime.map((d) => d.value)).toEqual([
      "approve_consensus",
      "override_time",
      "reject_question",
    ])
    expect(GATE_REVIEW_DECISIONS.originality.map((d) => d.value)).toEqual([
      "approve_originality",
      "keep_for_noncommercial_review",
      "reject_question",
    ])
    expect(GATE_REVIEW_DECISIONS.quality.map((d) => d.value)).toEqual([
      "approve",
      "approve_after_correction",
      "reject_question",
    ])
  })
})
