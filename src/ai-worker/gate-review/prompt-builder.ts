/**
 * WP-09 — Kapı gözden geçirici istem kurucuları (KÖR sözleşme).
 *
 * Kurallar (bağımsızlık ve kapı atlatma yasağı):
 * - Çözücü/gözden geçiren istemi SADECE kör bağlamdan kurulur:
 *   soru metni + seçenekler (+ ders/sınıf künyesi + kanonik kazanım
 *   kodu listesi yalnız müfredat incelemesinde). Üreticinin ÖNERİLERİ
 *   (proposed_correct_answer, solution alanları, metadata.outcome_code,
 *   metadata.required_outcome_id) isteme ASLA girmez — bu alanların
 *   sızdırılması kapı atlatmadır ve build* fonksiyonları bunu tip
 *   düzeyinde imkânsız kılar (allowlist veri yapısı).
 * - İki çağrının aynı modelden gelmesi tek başına bağımsızlık kanıtı
 *   değildir; kullanımda bu sınır dürüstçe belirtilir (bkz. run-gate-work).
 * - Yanıt sözleşmesi: katı JSON; ayrıştırıcılar kapı RPC sözleşmesine
 *   göre doğrular — geçersiz/eksik yanıt AKTARIMDA BAŞARI SAYILMAZ.
 */

export type GateOptions = {
  A: string
  B: string
  C: string
  D: string
  E: string
}

/** Kör istem bağlamı — allowlist alanları. Üretici önerileri burada YOKTUR. */
export interface GateBlindContext {
  clientQuestionId: string | null
  subjectName: string
  questionText: string
  options: GateOptions
  /** Yalnız müfredat incelemesi: kanonik kazanım kod listesi (kural kitabı). */
  canonicalOutcomeCodes?: Array<{ code: string; text: string }>
  /** Yalnız müfredat incelemesi: sınıf aralığı kısıtı. */
  gradeRange?: { min: number; max: number }
}

export type GateReplyParseError =
  | "noJsonFound"
  | "answerInvalid"
  | "confidenceMissing"
  | "confidenceRange"
  | "scoreRange"
  | "gradeRange"
  | "codeUnknown"
  | "booleanInvalid"
  | "missingField"

export type GateReplyParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: GateReplyParseError }

// ---------------------------------------------------------------------------
// Çözücü (cevap kapısı 033) — kör
// ---------------------------------------------------------------------------

export interface SolveReply {
  answer: "A" | "B" | "C" | "D" | "E"
  confidence: number
  reasoningShort: string
  blind: true
}

export function buildSolvePrompt(ctx: GateBlindContext): string {
  const options = ["A", "B", "C", "D", "E"]
    .map((letter) => `${letter}) ${ctx.options[letter as keyof GateOptions]}`)
    .join("\n")
  return [
    "Aşağıdaki çoktan seçmeli matematik sorusunu bağımsız ve kör biçimde çöz.",
    "Doğru cevabı sen kendi hesabınla bul; sınav anahtarı, öneri veya ipucu verilmemesine dikkat et.",
    "Yalnız GEÇERLİ JSON üret; başka hiçbir metin yazma.",
    "",
    `Ders: ${ctx.subjectName}`,
    `Soru:${ctx.clientQuestionId ? ` (id: ${ctx.clientQuestionId})` : ""}`,
    ctx.questionText,
    "",
    options,
    "",
    "Yanıt biçimi:",
    '{"answer_letter":"A|B|C|D|E","confidence":0.00-1.00,"reasoning_short":"kısa gerekçe (≤400 karakter)"}',
  ].join("\n")
}

const ANSWER_LETTERS = ["A", "B", "C", "D", "E"] as const

function extractJsonObject(raw: string): GateReplyParseResult<Record<string, unknown>> {
  const start = raw.indexOf("{")
  const end = raw.lastIndexOf("}")
  if (start < 0 || end <= start) return { ok: false, error: "noJsonFound" }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.slice(start, end + 1))
  } catch {
    return { ok: false, error: "noJsonFound" }
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "noJsonFound" }
  }
  return { ok: true, value: parsed as Record<string, unknown> }
}

function parseConfidence(value: unknown): number | GateReplyParseError {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return "confidenceMissing"
  }
  if (value < 0 || value > 1) return "confidenceRange"
  return value
}

export function parseSolveReply(raw: string): GateReplyParseResult<SolveReply> {
  const json = extractJsonObject(raw)
  if (!json.ok) return json
  const obj = json.value

  const answer = typeof obj["answer_letter"] === "string"
    ? obj["answer_letter"].trim().toUpperCase()
    : ""
  if (!ANSWER_LETTERS.includes(answer as (typeof ANSWER_LETTERS)[number])) {
    return { ok: false, error: "answerInvalid" }
  }

  const confidence = parseConfidence(obj["confidence"])
  if (typeof confidence === "string") return { ok: false, error: confidence }

  const reasoning = typeof obj["reasoning_short"] === "string" ? obj["reasoning_short"] : ""
  return {
    ok: true,
    value: {
      answer: answer as SolveReply["answer"],
      confidence,
      reasoningShort: reasoning.slice(0, 400),
      blind: true,
    },
  }
}

// ---------------------------------------------------------------------------
// Müfredat incelemesi (kapı 034) — kör (üreticinin önerdiği outcome yok)
// ---------------------------------------------------------------------------

export interface CurriculumReply {
  gradeLevel: number
  outcomeCode: string
  confidence: number
  summary: string
  blind: true
}

export function buildCurriculumPrompt(ctx: GateBlindContext): string {
  const options = Object.entries(ctx.options)
    .map(([letter, text]) => `${letter}) ${text}`)
    .join("\n")
  const codes = (ctx.canonicalOutcomeCodes ?? [])
    .map((entry) => `- ${entry.code}: ${entry.text}`)
    .join("\n")
  const min = ctx.gradeRange?.min ?? 9
  const max = ctx.gradeRange?.max ?? 12
  return [
    "Aşağıdaki matematik sorusunu incele ve müfredat sınıflandırmasını bağımsız yap.",
    "Senin görevin: hangi sınıf düzeyine ait olduğunu ve listeden EN UYGUN kazanım",
    "(kazanım kodu) seçmektir. Sınıf düzeyini sorunun gerektirdiği bilgi ve beceri",
    "düzeyinden KENDİN çıkar; sana sınıf numarası verilmemesine dikkat et.",
    "Yalnız listedeki kodlardan birini seçebilirsin; hiçbiri uygun değilse",
    "confidence değeri düşük verip en yakın kodu seç.",
    "Yalnız GEÇERLİ JSON üret; başka hiçbir metin yazma.",
    "",
    `Ders: ${ctx.subjectName}`,
    `Soru:${ctx.clientQuestionId ? ` (id: ${ctx.clientQuestionId})` : ""}`,
    ctx.questionText,
    "",
    options,
    "",
    "Kanonik kazanım kodları:",
    codes,
    "",
    "Yanıt biçimi:",
    `{"grade_level":${min}-"${max} arası tam sayı","outcome_code":"liste kısıtlı","confidence":0.00-1.00,"summary":"kısa gerekçe (≤400 karakter)"}`,
  ].join("\n")
}

export function parseCurriculumReply(
  raw: string,
  knownCodes: Set<string>,
  gradeRange: { min: number; max: number }
): GateReplyParseResult<CurriculumReply> {
  const json = extractJsonObject(raw)
  if (!json.ok) return json
  const obj = json.value

  const grade = obj["grade_level"]
  if (
    typeof grade !== "number" ||
    !Number.isInteger(grade) ||
    grade < gradeRange.min ||
    grade > gradeRange.max
  ) {
    return { ok: false, error: "gradeRange" }
  }

  const code = typeof obj["outcome_code"] === "string" ? obj["outcome_code"].trim() : ""
  if (code.length === 0) return { ok: false, error: "missingField" }
  if (!knownCodes.has(code)) return { ok: false, error: "codeUnknown" }

  const confidence = parseConfidence(obj["confidence"])
  if (typeof confidence === "string") return { ok: false, error: confidence }

  const summary = typeof obj["summary"] === "string" ? obj["summary"] : ""
  return {
    ok: true,
    value: { gradeLevel: grade, outcomeCode: code, confidence, summary: summary.slice(0, 400), blind: true },
  }
}

// ---------------------------------------------------------------------------
// Kalite incelemesi (kapı 037) — kör
// ---------------------------------------------------------------------------

export interface QualityReply {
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
  summary: string
  blind: true
}

export function buildQualityPrompt(ctx: GateBlindContext): string {
  const options = Object.entries(ctx.options)
    .map(([letter, text]) => `${letter}) ${text}`)
    .join("\n")
  return [
    "Aşağıdaki çoktan seçmeli matematik sorusunu kalite yönünden bağımsız incele.",
    "Skorları 0.00–1.00 arasında değerlendir; risk bayraklarını dürüst işaretle.",
    "Elinde cevap anahtarı, üretici önerisi veya çözüm metni YOK — bunlardan haberdar değilsin.",
    "Yalnız GEÇERLİ JSON üret; başka hiçbir metin yazma.",
    "",
    `Ders: ${ctx.subjectName}`,
    `Soru:${ctx.clientQuestionId ? ` (id: ${ctx.clientQuestionId})` : ""}`,
    ctx.questionText,
    "",
    options,
    "",
    "Yanıt biçimi:",
    '{"language_score":0.00-1.00,"scientific_accuracy_score":0.00-1.00,"clarity_score":0.00-1.00,"option_quality_score":0.00-1.00,"age_grade_language_score":0.00-1.00,"overall_quality_score":0.00-1.00,"ambiguous_wording":bool,"multiple_correct_answer_risk":bool,"no_correct_answer_risk":bool,"misleading_option_risk":bool,"confidence":0.00-1.00,"summary":"kısa gerekçe (≤400 karakter)"}',
  ].join("\n")
}

function parseScoreField(
  obj: Record<string, unknown>,
  key: string
): number | GateReplyParseError {
  const value = obj[key]
  if (typeof value !== "number" || !Number.isFinite(value)) return "scoreRange"
  if (value < 0 || value > 1) return "scoreRange"
  return value
}

function parseBoolField(obj: Record<string, unknown>, key: string): boolean | GateReplyParseError {
  const value = obj[key]
  if (typeof value === "boolean") return value
  if (value === undefined || value === null) return false // sözleşmede DEFAULT false
  return "booleanInvalid"
}

export function parseQualityReply(raw: string): GateReplyParseResult<QualityReply> {
  const json = extractJsonObject(raw)
  if (!json.ok) return json
  const obj = json.value

  const languageScore = parseScoreField(obj, "language_score")
  if (typeof languageScore === "string") return { ok: false, error: languageScore }
  const scientificAccuracyScore = parseScoreField(obj, "scientific_accuracy_score")
  if (typeof scientificAccuracyScore === "string") return { ok: false, error: scientificAccuracyScore }
  const clarityScore = parseScoreField(obj, "clarity_score")
  if (typeof clarityScore === "string") return { ok: false, error: clarityScore }
  const optionQualityScore = parseScoreField(obj, "option_quality_score")
  if (typeof optionQualityScore === "string") return { ok: false, error: optionQualityScore }
  const ageGradeLanguageScore = parseScoreField(obj, "age_grade_language_score")
  if (typeof ageGradeLanguageScore === "string") return { ok: false, error: ageGradeLanguageScore }
  const overallQualityScore = parseScoreField(obj, "overall_quality_score")
  if (typeof overallQualityScore === "string") return { ok: false, error: overallQualityScore }

  const ambiguousWording = parseBoolField(obj, "ambiguous_wording")
  if (typeof ambiguousWording === "string") return { ok: false, error: ambiguousWording }
  const multipleCorrectAnswerRisk = parseBoolField(obj, "multiple_correct_answer_risk")
  if (typeof multipleCorrectAnswerRisk === "string") return { ok: false, error: multipleCorrectAnswerRisk }
  const noCorrectAnswerRisk = parseBoolField(obj, "no_correct_answer_risk")
  if (typeof noCorrectAnswerRisk === "string") return { ok: false, error: noCorrectAnswerRisk }
  const misleadingOptionRisk = parseBoolField(obj, "misleading_option_risk")
  if (typeof misleadingOptionRisk === "string") return { ok: false, error: misleadingOptionRisk }

  const confidence = parseConfidence(obj["confidence"])
  if (typeof confidence === "string") return { ok: false, error: confidence }

  const summary = typeof obj["summary"] === "string" ? obj["summary"] : ""
  return {
    ok: true,
    value: {
      languageScore,
      scientificAccuracyScore,
      clarityScore,
      optionQualityScore,
      ageGradeLanguageScore,
      overallQualityScore,
      ambiguousWording,
      multipleCorrectAnswerRisk,
      noCorrectAnswerRisk,
      misleadingOptionRisk,
      confidence,
      summary: summary.slice(0, 400),
      blind: true,
    },
  }
}

// ---------------------------------------------------------------------------
// RPC parametre derleyici (migration 033/034/037 imzalarına birebir)
// ---------------------------------------------------------------------------

export const GATE_PROMPT_VERSION = "wp09-gate-review-p1"
export const GATE_PROVIDER_NAME = "opencode-cli"
export const GATE_PROVENANCE_PREFIX = "blind_ai_review"

export type GateCliSubmitParams =
  | {
      gate: "answer"
      p_verification_run_id: string
      p_solver_number: 1 | 2
      p_answer: string
      p_confidence: number
      p_provider_name: string
      p_model_name: string
      p_prompt_version: string
      p_reasoning_summary: string
      p_result: Record<string, unknown>
    }
  | {
      gate: "curriculum"
      p_verification_run_id: string
      p_reviewer_number: 1 | 2
      p_suggested_grade_level: number
      p_suggested_subject_id: string
      p_suggested_topic_id: string | null
      p_suggested_subtopic_id: string | null
      p_suggested_outcome_id: string | null
      p_confidence_score: number
      p_review_summary: string
      p_provider_name: string
      p_model_name: string
      p_prompt_version: string
      p_result: Record<string, unknown>
    }
  | {
      gate: "quality"
      p_quality_run_id: string
      p_reviewer_number: 1 | 2
      p_language_score: number
      p_scientific_accuracy_score: number
      p_clarity_score: number
      p_option_quality_score: number
      p_age_grade_language_score: number
      p_overall_quality_score: number
      p_ambiguous_wording: boolean
      p_multiple_correct_answer_risk: boolean
      p_no_correct_answer_risk: boolean
      p_misleading_option_risk: boolean
      p_confidence_score: number
      p_review_summary: string
      p_provider_name: string
      p_model_name: string
      p_prompt_version: string
      p_result: Record<string, unknown>
    }
