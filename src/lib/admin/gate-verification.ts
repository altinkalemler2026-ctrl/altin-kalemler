/**
 * WP-07 — Doğrulama kapısı iş akışı yardımcıları (salt mantık katmanı).
 *
 * Amacı: admin panelinde 79 Matematik P01 adayı için doğrulama kapılarının
 * (migration 033–037) insan adımlarını görünür kılmak ve gerçek girdiyle
 * `start_*` / `submit_*` / `review_*` / `evaluate_ai_question_readiness`
 * RPC'lerini çağırmaktır.
 *
 * Güvenlik sözleşmesi:
 * - Bu katman SADECE veri türetir ve form girdisini doğrular; hiçbir RPC
 *   çağırmaz. RPC yetki kontrolleri migration'larda `private` katmandadır ve
 *   sunucu aksiyonu ekstra fail-closed kontrolü yapar.
 * - Kapı sonucu SADECE gerçek `submit_*` gönderimiyle üretilir. Bu katman
 *   hiçbir koşulda `verified` değeri UYDURMAZ ve sahte girdi kaydetmez.
 * - İnsan bekleyen adım, detay RPC `get_candidate_question_batch_detail`
 *   (migration 126) döndürülen gerçek kapı alanlarından türetilir; veri yoksa
 *   adım "not_started"tır, tahmin üretilmez.
 */

import type { CandidateRecord, GateField } from "@/lib/admin/candidate-batches"

// ---------------------------------------------------------------------------
// Kapı kimlikleri ve RPC eşlemesi
// ---------------------------------------------------------------------------

/** Kapı anahtarı; panelde ve form alanlarında kullanılan sabit kimlik. */
export type GateKey =
  | "answer"
  | "curriculum"
  | "solveTime"
  | "originality"
  | "quality"
  | "readiness"

/** Kapının RPC katmanındaki run tablo/argüman eşlemesi (sunucu aksiyonu kullanır). */
export const GATE_RPC_NAMES: Readonly<
  Record<Exclude<GateKey, "readiness">, string>
> = {
  answer: "start_answer_verification",
  curriculum: "start_curriculum_fit_verification",
  solveTime: "start_solve_time_verification",
  originality: "start_originality_verification",
  quality: "start_question_quality_review",
}

/** Kapı adı → Türkçe başlık (arka planda dogrulama amaçlı kullanılır). */
export const GATE_TITLES: Readonly<Record<GateKey, string>> = {
  answer: "Cevap Doğrulama",
  curriculum: "Müfredat Uyumu",
  solveTime: "Çözüm Süresi",
  originality: "Özgünlük ve Telif",
  quality: "Soru Kalitesi",
  readiness: "Hazırlık Değerlendirmesi",
}

// ---------------------------------------------------------------------------
// Kapı durum türetme
// ---------------------------------------------------------------------------

/**
 * Kapının insan tarafındaki mevcut adımı. Veri gerçek run alanlarından
 * türetilir; hiçbiri UYDURULMAZ.
 */
export type GateStep =
  /** Run kaydı yok → "kapıyı başlat" adımı. */
  | "not_started"
  /** Bekleyen bağımsız gönderim: çözücü/gözden geçiren. */
  | "solver_1"
  | "solver_2"
  | "reviewer_1"
  | "reviewer_2"
  /** Uyuşmazlık/düşük güven: insan incelemesi bekliyor. */
  | "human_review"
  /** Kapı gerçek gönderimle doğrulandı. */
  | "verified"
  /** İnsan incelemesi tamamlandı ( karar kaydedildi). */
  | "human_decided"
  /** Run reddedildi. */
  | "rejected"

function gateFieldMap(
  fields: GateField[] | undefined
): Map<string, GateField["value"]> {
  const map = new Map<string, GateField["value"]>()
  for (const field of fields ?? []) map.set(field.key, field.value)
  return map
}

function fieldString(
  fields: GateField[] | undefined,
  key: string
): string | null {
  const value = gateFieldMap(fields).get(key)
  return typeof value === "string" && value.length > 0 ? value : null
}

function byField(
  fields: GateField[] | undefined
): Map<string, { value: GateField["value"] }> {
  const map = new Map()
  for (const field of fields ?? []) map.set(field.key, field)
  return map
}

function hasValue(
  fields: GateField[] | undefined,
  key: string
): boolean {
  const value = byField(fields).get(key)?.value
  return value !== null && value !== undefined && value !== ""
}

/** Run tablosundaki gerçek `consensus_status`/`status` değerine dayanır. */
function stepFromRun(fields: GateField[] | undefined): GateStep {
  const consensus = fieldString(fields, "consensus_status")
  const status = fieldString(fields, "status")
  const runStatus = consensus ?? status

  if (runStatus === null) return "not_started"

  switch (runStatus) {
    case "waiting_solver_1":
      return "solver_1"
    case "waiting_solver_2":
      return "solver_2"
    case "waiting_reviewer_1":
      return "reviewer_1"
    case "waiting_reviewer_2":
      return "reviewer_2"
    case "verified":
      return "verified"
    case "rejected":
      return "rejected"
    case "needs_human_review":
      return "human_review"
    default:
      return humanReviewStep(fields)
  }
}

/**
 * Mismatch/disagreement/low_confidence/blocked durumları insan
 * incelemesine sevk eder (033–037 konsensüs motorlarına göre). İnsan kararı
 * zaten kaydedildiyse "human_decided" gösterir.
 */
function humanReviewStep(
  fields: GateField[] | undefined
): GateStep {
  if (hasValue(fields, "human_decision")) return "human_decided"
  return "human_review"
}

/** Tek kapı için güncel insan adımı. */
export function deriveGateStep(
  candidate: CandidateRecord | null,
  key: Exclude<GateKey, "readiness">
): GateStep {
  if (!candidate) return "not_started"
  const gate = candidate.gates
  if (!gate) return "not_started"

  const fields =
    key === "answer"
      ? gate.answerVerification?.fields
      : key === "curriculum"
        ? gate.curriculumFit?.fields
        : key === "solveTime"
          ? gate.solveTimeVerification?.fields
          : key === "originality"
            ? gate.originalityVerification?.fields
            : gate.questionQuality?.fields

  return stepFromRun(fields)
}

/** Readiness özeti (en son readiness run'ından). */
export function readinessSummary(candidate: CandidateRecord | null): {
  status: string | null
  score: number | null
  blockers: string[]
} {
  if (!candidate?.gates.readiness) {
    return { status: null, score: null, blockers: [] }
  }
  const fields = candidate.gates.readiness.fields
  const status = fieldString(fields, "readiness_status")
  const rawScore = gateFieldMap(fields).get("readiness_score")
  const score = typeof rawScore === "number" && Number.isFinite(rawScore) ? rawScore : null
  const rawBlockers = gateFieldMap(fields).get("blocking_reasons")
  const blockers = Array.isArray(rawBlockers)
    ? rawBlockers.filter((b): b is string => typeof b === "string")
    : []
  return { status, score, blockers }
}

// ---------------------------------------------------------------------------
// Kayıtlı readiness ile canlı kapı durumunu ayırt etme (salt okuma)
// ---------------------------------------------------------------------------

/** 038 blocking_reasons kodları → kapı anahtarı (yalnız bilinen kodlar). */
const BLOCKER_CODE_GATES: Readonly<
  Record<string, Exclude<GateKey, "readiness">>
> = {
  answer_verification_not_passed: "answer",
  curriculum_fit_not_passed: "curriculum",
  solve_time_verification_not_passed: "solveTime",
  originality_verification_not_passed: "originality",
  question_quality_not_passed: "quality",
}

/** Kapı adımı → kullanıcıya söylenecek gerçek ihtiyaç (tamamlananlar null). */
const GATE_STEP_NEEDS: Readonly<Record<GateStep, string | null>> = {
  not_started: "Kapı henüz başlatılmadı; önce kapı başlatılmalı.",
  solver_1: "Birinci bağımsız çözücü sonucu bekleniyor.",
  solver_2: "İkinci bağımsız çözücü sonucu bekleniyor.",
  reviewer_1: "Birinci bağımsız gözden geçiren sonucu bekleniyor.",
  reviewer_2: "İkinci bağımsız gözden geçiren sonucu bekleniyor.",
  human_review: "Uyuşmazlık/düşük güven nedeniyle insan incelemesi bekleniyor.",
  verified: null,
  human_decided: null,
  rejected: "Kapı reddedildi; insan kararı gerekli.",
}

const WRITE_GATE_KEYS: readonly Exclude<GateKey, "readiness">[] = [
  "answer",
  "curriculum",
  "solveTime",
  "originality",
  "quality",
]

export interface CurrentGateNeed {
  gate: Exclude<GateKey, "readiness">
  title: string
  step: GateStep
  need: string
}

/**
 * Adayın GERÇEL kapı alanlarından türetilen güncel ihtiyaç listesi.
 * Kayıtlı readiness run'ına bakılmaz; hiçbir sonuç uydurulmaz.
 */
export function currentGateNeeds(candidate: CandidateRecord | null): CurrentGateNeed[] {
  if (!candidate) return []
  return WRITE_GATE_KEYS.flatMap((key) => {
    const step = deriveGateStep(candidate, key)
    const need = GATE_STEP_NEEDS[step]
    return need === null ? [] : [{ gate: key, title: GATE_TITLES[key], step, need }]
  })
}

/** `code (status)` biçimindeki engel metninden kodu ayırır. */
function blockerCode(reason: string): string {
  return reason.split(" (")[0]?.trim() ?? ""
}

export interface ReadinessFreshness {
  /** Kayıtlı engel metni; kapı artık doğrulanmış olduğu için bayattır. */
  staleBlockers: string[]
  /** Canlı kapı alanlarından türetilen güncel bekleyenler. */
  currentNeeds: CurrentGateNeed[]
  /** Kullanıcıya gösterilecek uyarı (yoksa null). */
  note: string | null
}

/**
 * Kayıtlı hazırlık sonucu ile canlı kapı durumunu karşılaştırır.
 * Yazma veya karar önermez; yalnızca "hangi alan güncel değil / bekliyor"
 * sorusunu gerçek veriyle yanıtlar.
 */
export function readinessFreshness(
  candidate: CandidateRecord | null
): ReadinessFreshness {
  const currentNeeds = currentGateNeeds(candidate)
  const passedGates = new Set<Exclude<GateKey, "readiness">>()
  for (const key of WRITE_GATE_KEYS) {
    const step = candidate ? deriveGateStep(candidate, key) : "not_started"
    if (step === "verified" || step === "human_decided") passedGates.add(key)
  }

  const blockers = readinessSummary(candidate).blockers
  const staleBlockers = blockers.filter((reason) => {
    const gate = BLOCKER_CODE_GATES[blockerCode(reason)]
    return gate !== undefined && passedGates.has(gate)
  })

  let note: string | null = null
  if (staleBlockers.length > 0) {
    const titles = Array.from(
      new Set(
        staleBlockers.map(
          (reason) => GATE_TITLES[BLOCKER_CODE_GATES[blockerCode(reason)]!]
        )
      )
    )
    note =
      `Kayıtlı hazırlık sonucu güncel değil: ${titles.join(", ")} kapısı artık doğrulandı, ` +
      "ancak kayıtlı engel listede duruyor. Karar vermeden önce hazırlığı yeniden değerlendirin; " +
      "bu ekran otomatik onay vermez."
  } else if (
    candidate !== null &&
    currentNeeds.length === 0 &&
    readinessSummary(candidate).status !== "ready_for_human_review"
  ) {
    note =
      "Bütün doğrulama kapıları tamamlandı; kayıtlı hazırlık sonucu hâlâ eski. " +
      "Karar vermeden önce hazırlığı yeniden değerlendirin; bu ekran otomatik onay vermez."
  }
  return { staleBlockers, currentNeeds, note }
}

// ---------------------------------------------------------------------------
// Form ayrıştırma/validasyon (saf; sunucu aksiyonu ve testler kullanır)
// ---------------------------------------------------------------------------

export type GateFormError =
  | "answerInvalid"
  | "confidenceInvalid"
  | "secondsInvalid"
  | "scoreInvalid"
  | "riskLevelInvalid"
  | "similarityTypeInvalid"
  | "gradeInvalid"
  | "subjectInvalid"
  | "reviewDecisionInvalid"
  | "typeInvalid"
  | "missingField"

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isStagingUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value)
}

function str(form: FormData, key: string): string {
  const value = form.get(key)
  return typeof value === "string" ? value.trim() : ""
}

function numOrNull(
  form: FormData,
  key: string
): number | "invalid" | null {
  const raw = str(form, key)
  if (raw.length === 0) return null
  const value = Number(raw.replace(",", "."))
  if (!Number.isFinite(value)) return "invalid"
  return value
}

function numRequired(
  form: FormData,
  key: string,
  min: number,
  max: number
): number | GateFormError {
  const value = numOrNull(form, key)
  if (value === null || value === "invalid") return "missingField"
  if (value < min || value > max) return "scoreInvalid"
  return value
}

function intRequired(
  form: FormData,
  key: string,
  min: number
): number | GateFormError {
  const value = numOrNull(form, key)
  if (value === null || value === "invalid") return "missingField"
  if (!Number.isInteger(value) || value < min) return "secondsInvalid"
  return value
}

function bool(
  form: FormData,
  key: string
): boolean {
  return str(form, key) === "on" || str(form, key) === "true"
}

function nullableText(form: FormData, key: string): string | null {
  const value = str(form, key)
  return value.length > 0 ? value : null
}

/** Cevap şıkkı: A–E (033 sözleşmesi). */
const ANSWER_OPTIONS = ["A", "B", "C", "D", "E"] as const

/** Özgünlük run tablosu CHECK'indeki benzerlik türleri. */
export const SIMILARITY_TYPES = [
  "exact",
  "text",
  "semantic",
  "structure",
  "concept",
  "solution_path",
] as const

/** Özgünlük run tablosu CHECK'indeki telif risk seviyeleri. */
export const COPYRIGHT_RISK_LEVELS = [
  "unknown",
  "low",
  "medium",
  "high",
  "blocked",
] as const

// --- gönderim formları ------------------------------------------------------

export type AnswerSubmitInput = {
  stagingQuestionId: string
  solverNumber: 1 | 2
  answer: (typeof ANSWER_OPTIONS)[number]
  confidence: number
  providerName: string | null
  modelName: string | null
  promptVersion: string | null
  reasoningSummary: string | null
}

export type CurriculumSubmitInput = {
  stagingQuestionId: string
  reviewerNumber: 1 | 2
  suggestedGradeLevel: number
  suggestedSubjectId: string
  suggestedTopicId: string | null
  suggestedSubtopicId: string | null
  suggestedOutcomeId: string | null
  confidence: number
  prerequisiteViolation: boolean
  reviewSummary: string | null
}

export type SolveTimeSubmitInput = {
  stagingQuestionId: string
  reviewerNumber: 1 | 2
  readingSeconds: number
  reasoningSeconds: number
  visualAnalysisSeconds: number
  calculationSeconds: number
  otherSeconds: number
  recommendedRaceLimitSeconds: number
  confidence: number
  reviewSummary: string | null
}

export type OriginalitySubmitInput = {
  stagingQuestionId: string
  reviewerNumber: 1 | 2
  originalityScore: number
  exactSimilarityScore: number
  textSimilarityScore: number
  semanticSimilarityScore: number
  structuralSimilarityScore: number
  conceptSimilarityScore: number
  solutionPathSimilarityScore: number
  highestSimilarityType: (typeof SIMILARITY_TYPES)[number]
  copyrightRiskLevel: (typeof COPYRIGHT_RISK_LEVELS)[number]
  confidence: number
  reviewSummary: string | null
}

export type QualitySubmitInput = {
  stagingQuestionId: string
  reviewerNumber: 1 | 2
  languageScore: number
  scientificAccuracyScore: number
  clarityScore: number
  optionQualityScore: number
  ageGradeLanguageScore: number
  overallQualityScore: number
  ambiguousWording: boolean
  multipleCorrectAnswerRisk: boolean
  noCorrectAnswerRisk: boolean
  misleadingOptionRisk: boolean
  confidence: number
  reviewSummary: string | null
}

export type GateReviewInput = {
  stagingQuestionId: string
  gate: Exclude<GateKey, "readiness">
  decision: string
  finalAnswer: string | null
  overrideTotalSeconds: number | null
  overrideRaceLimitSeconds: number | null
}

export type GateFormResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: GateFormError }

function parseConfidence(form: FormData): number | GateFormError {
  return numRequired(form, "confidence", 0, 1)
}

export function parseAnswerSubmitForm(
  form: FormData
): GateFormResult<AnswerSubmitInput> {
  const stagingQuestionId = str(form, "stagingQuestionId")
  if (!isStagingUuid(stagingQuestionId)) return { ok: false, error: "missingField" }

  const solverRaw = str(form, "solverNumber")
  const solverNumber = solverRaw === "1" ? 1 : solverRaw === "2" ? 2 : null
  if (solverNumber === null) return { ok: false, error: "missingField" }

  const answer = str(form, "answer").toUpperCase()
  if (!ANSWER_OPTIONS.includes(answer as (typeof ANSWER_OPTIONS)[number])) {
    return { ok: false, error: "answerInvalid" }
  }

  const confidence = parseConfidence(form)
  if (typeof confidence === "string") return { ok: false, error: confidence }

  return {
    ok: true,
    value: {
      stagingQuestionId,
      solverNumber,
      answer: answer as (typeof ANSWER_OPTIONS)[number],
      confidence,
      providerName: nullableText(form, "providerName"),
      modelName: nullableText(form, "modelName"),
      promptVersion: nullableText(form, "promptVersion"),
      reasoningSummary: nullableText(form, "reasoningSummary"),
    },
  }
}

export function parseCurriculumSubmitForm(
  form: FormData
): GateFormResult<CurriculumSubmitInput> {
  const stagingQuestionId = str(form, "stagingQuestionId")
  if (!isStagingUuid(stagingQuestionId)) return { ok: false, error: "missingField" }

  const reviewerRaw = str(form, "reviewerNumber")
  const reviewerNumber = reviewerRaw === "1" ? 1 : reviewerRaw === "2" ? 2 : null
  if (reviewerNumber === null) return { ok: false, error: "missingField" }

  const grade = numOrNull(form, "suggestedGradeLevel")
  if (grade === null || grade === "invalid" || !Number.isInteger(grade) || grade < 1 || grade > 12) {
    return { ok: false, error: "gradeInvalid" }
  }

  const subjectId = str(form, "suggestedSubjectId")
  if (!isStagingUuid(subjectId)) return { ok: false, error: "subjectInvalid" }

  const parseUuid = (key: string): { ok: true; value: string | null } | { ok: false; error: GateFormError } => {
    const value = str(form, key)
    if (value.length === 0) return { ok: true, value: null }
    if (!isStagingUuid(value)) return { ok: false, error: "subjectInvalid" }
    return { ok: true, value }
  }
  const suggestedTopicId = parseUuid("suggestedTopicId")
  if (!suggestedTopicId.ok) return suggestedTopicId
  const suggestedSubtopicId = parseUuid("suggestedSubtopicId")
  if (!suggestedSubtopicId.ok) return suggestedSubtopicId
  const suggestedOutcomeId = parseUuid("suggestedOutcomeId")
  if (!suggestedOutcomeId.ok) return suggestedOutcomeId

  const confidence = parseConfidence(form)
  if (typeof confidence === "string") return { ok: false, error: confidence }

  return {
    ok: true,
    value: {
      stagingQuestionId,
      reviewerNumber,
      suggestedGradeLevel: grade,
      suggestedSubjectId: subjectId,
      suggestedTopicId: suggestedTopicId.value,
      suggestedSubtopicId: suggestedSubtopicId.value,
      suggestedOutcomeId: suggestedOutcomeId.value,
      confidence,
      prerequisiteViolation: bool(form, "prerequisiteViolation"),
      reviewSummary: nullableText(form, "reviewSummary"),
    },
  }
}

export function parseSolveTimeSubmitForm(
  form: FormData
): GateFormResult<SolveTimeSubmitInput> {
  const stagingQuestionId = str(form, "stagingQuestionId")
  if (!isStagingUuid(stagingQuestionId)) return { ok: false, error: "missingField" }

  const reviewerRaw = str(form, "reviewerNumber")
  const reviewerNumber = reviewerRaw === "1" ? 1 : reviewerRaw === "2" ? 2 : null
  if (reviewerNumber === null) return { ok: false, error: "missingField" }

  // 5 süre bileşeni ve yarışma limiti saniye cinsinden ZORUNLU (migration 035).
  const reading = intRequired(form, "readingSeconds", 0)
  if (typeof reading === "string") return { ok: false, error: reading }
  const reasoning = intRequired(form, "reasoningSeconds", 0)
  if (typeof reasoning === "string") return { ok: false, error: reasoning }
  const visual = intRequired(form, "visualAnalysisSeconds", 0)
  if (typeof visual === "string") return { ok: false, error: visual }
  const calculation = intRequired(form, "calculationSeconds", 0)
  if (typeof calculation === "string") return { ok: false, error: calculation }
  const other = intRequired(form, "otherSeconds", 0)
  if (typeof other === "string") return { ok: false, error: other }

  const raceLimit = intRequired(form, "recommendedRaceLimitSeconds", 1)
  if (typeof raceLimit === "string") return { ok: false, error: raceLimit }

  const confidence = parseConfidence(form)
  if (typeof confidence === "string") return { ok: false, error: confidence }

  return {
    ok: true,
    value: {
      stagingQuestionId,
      reviewerNumber,
      readingSeconds: reading,
      reasoningSeconds: reasoning,
      visualAnalysisSeconds: visual,
      calculationSeconds: calculation,
      otherSeconds: other,
      recommendedRaceLimitSeconds: raceLimit,
      confidence,
      reviewSummary: nullableText(form, "reviewSummary"),
    },
  }
}

function parseScore(
  form: FormData,
  key: string
): number | GateFormError {
  return numRequired(form, key, 0, 1)
}

export function parseOriginalitySubmitForm(
  form: FormData
): GateFormResult<OriginalitySubmitInput> {
  const stagingQuestionId = str(form, "stagingQuestionId")
  if (!isStagingUuid(stagingQuestionId)) return { ok: false, error: "missingField" }

  const reviewerRaw = str(form, "reviewerNumber")
  const reviewerNumber = reviewerRaw === "1" ? 1 : reviewerRaw === "2" ? 2 : null
  if (reviewerNumber === null) return { ok: false, error: "missingField" }

  const originalityScore = numRequired(form, "originalityScore", 0, 1)
  if (typeof originalityScore === "string") return { ok: false, error: originalityScore }
  const exactSimilarityScore = numRequired(form, "exactSimilarityScore", 0, 1)
  if (typeof exactSimilarityScore === "string") return { ok: false, error: exactSimilarityScore }
  const textSimilarityScore = numRequired(form, "textSimilarityScore", 0, 1)
  if (typeof textSimilarityScore === "string") return { ok: false, error: textSimilarityScore }
  const semanticSimilarityScore = numRequired(form, "semanticSimilarityScore", 0, 1)
  if (typeof semanticSimilarityScore === "string") return { ok: false, error: semanticSimilarityScore }
  const structuralSimilarityScore = numRequired(form, "structuralSimilarityScore", 0, 1)
  if (typeof structuralSimilarityScore === "string") return { ok: false, error: structuralSimilarityScore }
  const conceptSimilarityScore = numRequired(form, "conceptSimilarityScore", 0, 1)
  if (typeof conceptSimilarityScore === "string") return { ok: false, error: conceptSimilarityScore }
  const solutionPathSimilarityScore = numRequired(form, "solutionPathSimilarityScore", 0, 1)
  if (typeof solutionPathSimilarityScore === "string") return { ok: false, error: solutionPathSimilarityScore }

  const similarityRaw = str(form, "highestSimilarityType")
  if (
    !SIMILARITY_TYPES.includes(
      similarityRaw as (typeof SIMILARITY_TYPES)[number]
    )
  ) {
    return { ok: false, error: "similarityTypeInvalid" }
  }

  const riskRaw = str(form, "copyrightRiskLevel")
  if (
    !COPYRIGHT_RISK_LEVELS.includes(
      riskRaw as (typeof COPYRIGHT_RISK_LEVELS)[number]
    )
  ) {
    return { ok: false, error: "riskLevelInvalid" }
  }

  const confidence = parseConfidence(form)
  if (typeof confidence === "string") return { ok: false, error: confidence }

  return {
    ok: true,
    value: {
      stagingQuestionId,
      reviewerNumber,
      originalityScore,
      exactSimilarityScore,
      textSimilarityScore,
      semanticSimilarityScore,
      structuralSimilarityScore,
      conceptSimilarityScore,
      solutionPathSimilarityScore,
      highestSimilarityType: similarityRaw as (typeof SIMILARITY_TYPES)[number],
      copyrightRiskLevel: riskRaw as (typeof COPYRIGHT_RISK_LEVELS)[number],
      confidence,
      reviewSummary: nullableText(form, "reviewSummary"),
    },
  }
}

export function parseQualitySubmitForm(
  form: FormData
): GateFormResult<QualitySubmitInput> {
  const stagingQuestionId = str(form, "stagingQuestionId")
  if (!isStagingUuid(stagingQuestionId)) return { ok: false, error: "missingField" }

  const reviewerRaw = str(form, "reviewerNumber")
  const reviewerNumber = reviewerRaw === "1" ? 1 : reviewerRaw === "2" ? 2 : null
  if (reviewerNumber === null) return { ok: false, error: "missingField" }

  const languageScore = parseScore(form, "languageScore")
  if (typeof languageScore === "string") return { ok: false, error: languageScore }
  const scientificAccuracyScore = parseScore(form, "scientificAccuracyScore")
  if (typeof scientificAccuracyScore === "string") return { ok: false, error: scientificAccuracyScore }
  const clarityScore = parseScore(form, "clarityScore")
  if (typeof clarityScore === "string") return { ok: false, error: clarityScore }
  const optionQualityScore = parseScore(form, "optionQualityScore")
  if (typeof optionQualityScore === "string") return { ok: false, error: optionQualityScore }
  const ageGradeLanguageScore = parseScore(form, "ageGradeLanguageScore")
  if (typeof ageGradeLanguageScore === "string") return { ok: false, error: ageGradeLanguageScore }
  const overallQualityScore = parseScore(form, "overallQualityScore")
  if (typeof overallQualityScore === "string") return { ok: false, error: overallQualityScore }

  const confidence = parseConfidence(form)
  if (typeof confidence === "string") return { ok: false, error: confidence }

  return {
    ok: true,
    value: {
      stagingQuestionId,
      reviewerNumber,
      languageScore,
      scientificAccuracyScore,
      clarityScore,
      optionQualityScore,
      ageGradeLanguageScore,
      overallQualityScore,
      ambiguousWording: bool(form, "ambiguousWording"),
      multipleCorrectAnswerRisk: bool(form, "multipleCorrectAnswerRisk"),
      noCorrectAnswerRisk: bool(form, "noCorrectAnswerRisk"),
      misleadingOptionRisk: bool(form, "misleadingOptionRisk"),
      confidence,
      reviewSummary: nullableText(form, "reviewSummary"),
    },
  }
}

// --- insan incelemesi formu -------------------------------------------------

/** Her kapının insan karar sözcük dağarcığı (033–037 sözleşme, ham status). */
export const GATE_REVIEW_DECISIONS: Readonly<
  Record<Exclude<GateKey, "readiness">, ReadonlyArray<{ value: string; label: string }>>
> = {
  answer: [
    { value: "approve", label: "Onayla (mevcut cevap doğru)" },
    { value: "correct_answer_changed", label: "Doğru cevabı düzelt" },
    { value: "reject_question", label: "Soruyu reddet" },
  ],
  curriculum: [
    { value: "approve", label: "Onayla (müfredat eşleşmesi doğru)" },
    { value: "correct_classification", label: "Sınıflandırmayı düzelt" },
    { value: "reject_question", label: "Soruyu reddet" },
  ],
  solveTime: [
    { value: "approve_consensus", label: "Uzlaşmayı onayla" },
    { value: "override_time", label: "Süreyi elle belirle" },
    { value: "reject_question", label: "Soruyu reddet" },
  ],
  originality: [
    { value: "approve_originality", label: "Özgünlüğü onayla" },
    { value: "keep_for_noncommercial_review", label: "Ticari inceleme için beklet" },
    { value: "reject_question", label: "Soruyu reddet" },
  ],
  quality: [
    { value: "approve", label: "Onayla" },
    { value: "approve_after_correction", label: "Düzeltme sonrası onayla" },
    { value: "reject_question", label: "Soruyu reddet" },
  ],
}

export function parseGateReviewForm(
  form: FormData
): GateFormResult<GateReviewInput> {
  const stagingQuestionId = str(form, "stagingQuestionId")
  if (!isStagingUuid(stagingQuestionId)) return { ok: false, error: "missingField" }

  const gateRaw = str(form, "gate")
  if (!(gateRaw in GATE_REVIEW_DECISIONS)) {
    return { ok: false, error: "typeInvalid" }
  }
  const gate = gateRaw as Exclude<GateKey, "readiness">

  const decision = str(form, "decision")
  const allowed = GATE_REVIEW_DECISIONS[gate]
  if (!allowed.some((entry) => entry.value === decision)) {
    return { ok: false, error: "reviewDecisionInvalid" }
  }
  const finalAnswer = nullableText(form, "finalAnswer")?.toUpperCase() ?? null
  if (finalAnswer !== null && !ANSWER_OPTIONS.includes(finalAnswer as (typeof ANSWER_OPTIONS)[number])) {
    return { ok: false, error: "answerInvalid" }
  }

  const overrideTotal = numOrNull(form, "overrideTotalSeconds")
  const overrideRace = numOrNull(form, "overrideRaceLimitSeconds")

  return {
    ok: true,
    value: {
      stagingQuestionId,
      gate,
      decision,
      finalAnswer: gate === "answer" ? finalAnswer : null,
      overrideTotalSeconds:
        gate === "solveTime"
          ? typeof overrideTotal === "number"
            ? overrideTotal
            : null
          : null,
      overrideRaceLimitSeconds:
        gate === "solveTime"
          ? typeof overrideRace === "number"
            ? overrideRace
            : null
          : null,
    },
  }
}
