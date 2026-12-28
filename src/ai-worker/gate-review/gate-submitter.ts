/**
 * WP-09 — Kapı gönderim parametre derleyici + SQL renderer.
 *
 * Amaç: TÜM gönderimler TEK derleyici üzerinden, migration imzalarına
 * birebir parametre adlarıyla üretilir.
 * - Supabase-js aktarımı (üretim; SUPABASE_SERVICE_ROLE_KEY env ile)
 * - psql SQL render (yerel yetkili sunucu tarafı; JWT claim deseni)
 * ikisi de AYNI parametre kümesini kullanır → taşıma farkı yalnız
 * transport düzeyinde olur, parametre hizası tek yerden doğrulanır.
 * Bu katman HİÇBİR değer UYDURMAZ; parametreler yalnız gerçek kanal
 * yanıtından (kör çözüm/inceleme) derlenir.
 */

import type {
  CurriculumReply,
  GateCliSubmitParams,
  QualityReply,
  SolveReply,
} from "./prompt-builder.ts"
import { GATE_PROMPT_VERSION, GATE_PROVIDER_NAME, GATE_PROVENANCE_PREFIX } from "./prompt-builder.ts"

export interface ChannelProvenance {
  sessionId: string
  inputTokens: number
  outputTokens: number
  promptSha256Hex: string
}

/** Boş/null kontrolü: SQL literal güvenli tek tırnak kaçışı. */
export function sqlString(value: string | null | undefined): string {
  if (value === null || value === undefined) return "NULL"
  return `'${value.replaceAll("'", "''")}'`
}

function provenanceRecord(
  reply: SolveReply | CurriculumReply | QualityReply,
  model: string,
  channel: ChannelProvenance
): Record<string, unknown> {
  return {
    [`_${GATE_PROVENANCE_PREFIX}`]: {
      blind: true,
      provider: GATE_PROVIDER_NAME,
      model,
      model_source: "opencode-cli-stdin",
      prompt_version: GATE_PROMPT_VERSION,
      prompt_sha256: channel.promptSha256Hex,
      cli_session_id: channel.sessionId,
      tokens: { input: channel.inputTokens, output: channel.outputTokens },
      independence_note:
        "Aynı modelden iki kör çağrı tek başına bağımsızlık kanıtı değildir; tam bağımsızlık insan ikinci çözümle panelden sağlanır.",
    },
    client_reply: reply,
  }
}

export function buildAnswerSubmitParams(input: {
  runId: string
  solverNumber: 1 | 2
  reply: SolveReply
  model: string
  channel: ChannelProvenance
}): GateCliSubmitParams {
  return {
    gate: "answer",
    p_verification_run_id: input.runId,
    p_solver_number: input.solverNumber,
    p_answer: input.reply.answer,
    p_confidence: input.reply.confidence,
    p_provider_name: GATE_PROVIDER_NAME,
    p_model_name: input.model,
    p_prompt_version: GATE_PROMPT_VERSION,
    p_reasoning_summary: input.reply.reasoningShort,
    p_result: provenanceRecord(input.reply, input.model, input.channel),
  }
}

export function buildCurriculumSubmitParams(input: {
  runId: string
  reviewerNumber: 1 | 2
  subjectId: string
  topicId: string | null
  subtopicId: string | null
  outcomeId: string | null
  reply: CurriculumReply
  model: string
  channel: ChannelProvenance
}): GateCliSubmitParams {
  return {
    gate: "curriculum",
    p_verification_run_id: input.runId,
    p_reviewer_number: input.reviewerNumber,
    p_suggested_grade_level: input.reply.gradeLevel,
    p_suggested_subject_id: input.subjectId,
    // Konu/alt-konu seçilen kanonik kazanımın DOĞRULANMIŞ DB satırından
    // türetilir (uydurma yok); seçilen kazanım o konuya zaten bağlıdır.
    p_suggested_topic_id: input.topicId,
    p_suggested_subtopic_id: input.subtopicId,
    p_suggested_outcome_id: input.outcomeId,
    p_confidence_score: input.reply.confidence,
    p_review_summary: input.reply.summary,
    p_provider_name: GATE_PROVIDER_NAME,
    p_model_name: input.model,
    p_prompt_version: GATE_PROMPT_VERSION,
    p_result: provenanceRecord(input.reply, input.model, input.channel),
  }
}

export function buildQualitySubmitParams(input: {
  runId: string
  reviewerNumber: 1 | 2
  reply: QualityReply
  model: string
  channel: ChannelProvenance
}): GateCliSubmitParams {
  return {
    gate: "quality",
    p_quality_run_id: input.runId,
    p_reviewer_number: input.reviewerNumber,
    p_language_score: input.reply.languageScore,
    p_scientific_accuracy_score: input.reply.scientificAccuracyScore,
    p_clarity_score: input.reply.clarityScore,
    p_option_quality_score: input.reply.optionQualityScore,
    p_age_grade_language_score: input.reply.ageGradeLanguageScore,
    p_overall_quality_score: input.reply.overallQualityScore,
    p_ambiguous_wording: input.reply.ambiguousWording,
    p_multiple_correct_answer_risk: input.reply.multipleCorrectAnswerRisk,
    p_no_correct_answer_risk: input.reply.noCorrectAnswerRisk,
    p_misleading_option_risk: input.reply.misleadingOptionRisk,
    p_confidence_score: input.reply.confidence,
    p_review_summary: input.reply.summary,
    p_provider_name: GATE_PROVIDER_NAME,
    p_model_name: input.model,
    p_prompt_version: GATE_PROMPT_VERSION,
    p_result: provenanceRecord(input.reply, input.model, input.channel),
  }
}

// ---------------------------------------------------------------------------
// SQL render (psql; migration imzalarındaki PUBLIC wrapper'lar)
// ---------------------------------------------------------------------------

/**
 * SQL render (psql; migration imzalarındaki PUBLIC wrapper'lar, TAM
 * konumsal listede — ara parametreler açık NULL/cast ile, çünkü section
 * fonksiyonlarda DEFAULT'lu ara parametreler atlanamaz).
 *
 * Imza eşlemesi:
 *  - answer (033): 9 parametre
 *  - curriculum (034): 21 parametre; topic/subtopic NULL, 5 fit skoru NULL,
 *    prerequisite=false, details/required_prior NULL
 *  - quality (037): 24 parametre; 10 boolean (4'ü gerçek bildirim,
 *    6'sı varsayılan false), 3 öneri NULL, 3 fit skoru NULL
 */

/**
 * Gönderim çağrısını tek transaction SQL metni olarak üretir. JWT claim
 * desenini metin içine yerleştirir (gizli YOK; container içi yetkili
 * sunucu tarafı deseni, MAT-P01-INTAKE kanıtında kullanılanla aynı).
 */
export function renderSubmitSql(params: GateCliSubmitParams): string {
  if (params.gate === "answer") {
    // 033: (run_id, solver_number, answer, confidence, provider, model,
    //        prompt_version, reasoning_summary, result)
    const body = [
      sqlString(params.p_verification_run_id),
      String(params.p_solver_number),
      sqlString(params.p_answer),
      String(params.p_confidence),
      sqlString(params.p_provider_name),
      sqlString(params.p_model_name),
      sqlString(params.p_prompt_version),
      sqlString(params.p_reasoning_summary),
      sqlString(JSON.stringify(params.p_result)) + "::jsonb",
    ].join(", ")
    return `BEGIN;\nSELECT set_config('request.jwt.claim.role', 'service_role', true);\nSELECT public.submit_answer_solver_result(${body});\nCOMMIT;\n`
  }
  if (params.gate === "curriculum") {
    // 034: 21 parametre (bkz. yukarıdaki eşleme); p_details = provenance
    const body = [
      sqlString(params.p_verification_run_id),
      String(params.p_reviewer_number),
      sqlString(String(params.p_suggested_grade_level)) + "::smallint",
      sqlString(params.p_suggested_subject_id) + "::uuid",
      params.p_suggested_topic_id === null
        ? "NULL::uuid"
        : sqlString(params.p_suggested_topic_id) + "::uuid",
      params.p_suggested_subtopic_id === null
        ? "NULL::uuid"
        : sqlString(params.p_suggested_subtopic_id) + "::uuid",
      params.p_suggested_outcome_id === null
        ? "NULL::uuid"
        : sqlString(params.p_suggested_outcome_id) + "::uuid",
      "NULL::numeric",
      "NULL::numeric",
      "NULL::numeric",
      "NULL::numeric",
      "NULL::numeric",
      "FALSE",
      "NULL::jsonb",
      "NULL::jsonb",
      String(params.p_confidence_score),
      sqlString(params.p_provider_name),
      sqlString(params.p_model_name),
      sqlString(params.p_prompt_version),
      sqlString(params.p_review_summary),
      sqlString(JSON.stringify(params.p_result)) + "::jsonb",
    ].join(", ")
    return `BEGIN;\nSELECT set_config('request.jwt.claim.role', 'service_role', true);\nSELECT public.submit_curriculum_fit_review(${body});\nCOMMIT;\n`
  }
  // quality (037): 24 parametre
  const qualityBooleans = [
    params.p_ambiguous_wording,
    params.p_multiple_correct_answer_risk,
    params.p_no_correct_answer_risk,
    params.p_misleading_option_risk,
    false, // scientific_error_detected (isteme dahil değil; ayrık kontrol)
    false, // factual_error_detected
    false, // grammar_problem_detected
    false, // age_inappropriate_language
    false, // missing_information_detected
    false, // unnecessary_information_problem
  ]
  const body = [
    sqlString(params.p_quality_run_id),
    String(params.p_reviewer_number),
    String(params.p_language_score),
    String(params.p_scientific_accuracy_score),
    String(params.p_clarity_score),
    String(params.p_option_quality_score),
    String(params.p_age_grade_language_score),
    String(params.p_overall_quality_score),
    ...qualityBooleans.map((b) => String(b)),
    "NULL::text",
    "NULL::text",
    "NULL::text",
    "NULL::numeric",
    "NULL::numeric",
    "NULL::numeric",
    String(params.p_confidence_score),
    sqlString(params.p_provider_name),
    sqlString(params.p_model_name),
    sqlString(params.p_prompt_version),
    sqlString(params.p_review_summary),
    "'{}'::jsonb, '{}'::jsonb, " + sqlString(JSON.stringify(params.p_result)) + "::jsonb",
  ].join(", ")
  return `BEGIN;\nSELECT set_config('request.jwt.claim.role', 'service_role', true);\nSELECT public.submit_question_quality_review(${body});\nCOMMIT;\n`
}
