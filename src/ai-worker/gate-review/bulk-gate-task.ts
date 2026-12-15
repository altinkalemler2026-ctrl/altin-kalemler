/**
 * WP-10 — Toplu kapı görevi için saf (pure) yardımcılar.
 *
 * Bu modül yan etkisizdir: DB'ye yazmaz, model çağrısı yapmaz. Worker ve
 * testler aynı işlevleri kullanır; böylece "içerik değişti" kararı, kör
 * bağlam kurulumu ve RPC parametre eşlemesi tek yerde tanımlıdır.
 */

import type { GateBlindContext, GateCliSubmitParams } from "./prompt-builder.ts"

/** Plan anında saklanan içerik anlık görüntüsü alanları. */
export const BULK_SNAPSHOT_FIELDS = [
  "question_text",
  "option_a",
  "option_b",
  "option_c",
  "option_d",
  "option_e",
  "proposed_correct_answer",
  "grade_level",
  "subject_id",
  "topic_id",
  "subtopic_id",
  "solve_time_seconds",
  "curriculum_version_id",
] as const

export type BulkSnapshotField = (typeof BULK_SNAPSHOT_FIELDS)[number]

function normalize(value: unknown): string | number | null {
  if (value === null || value === undefined) return null
  if (typeof value === "number") return value
  if (typeof value === "string") return value
  return String(value)
}

function readField(source: Record<string, unknown>, field: string): unknown {
  return Object.prototype.hasOwnProperty.call(source, field)
    ? source[field]
    : null
}

/**
 * Plan anındaki içerik ile mevcut içeriği karşılaştırır.
 *
 * Dönen liste boşsa içerik değişmemiştir. Doluysa içerik değişmiştir ve
 * eski sonuç sessizce güncel kabul EDİLMEZ (fail-closed): model çağrısı
 * yapılmaz, görev teknik hata olarak işaretlenir.
 */
export function compareContentSnapshots(
  planned: unknown,
  current: unknown
): BulkSnapshotField[] {
  const plannedRecord =
    typeof planned === "object" && planned !== null
      ? (planned as Record<string, unknown>)
      : {}
  const currentRecord =
    typeof current === "object" && current !== null
      ? (current as Record<string, unknown>)
      : {}

  const changed: BulkSnapshotField[] = []
  for (const field of BULK_SNAPSHOT_FIELDS) {
    const before = normalize(readField(plannedRecord, field))
    const after = normalize(readField(currentRecord, field))
    if (before !== after) changed.push(field)
  }
  return changed
}

/** Worker'ın aldığı görev kaydı (RPC çıktısının allowlist'i). */
export interface BulkClaimedTask {
  task_id: string
  bulk_run_id: string
  staging_question_id: string
  candidate_position: number
  gate_key: "answer" | "curriculum" | "quality"
  gate_role: "solver_1" | "solver_2" | "reviewer_1" | "reviewer_2"
  attempt_count: number
  gate_run_id: string | null
  content_snapshot: Record<string, unknown>
  current_snapshot: Record<string, unknown>
  model: string
  blind_context: {
    clientQuestionId: string | null
    subjectName: string
    questionText: string
    options: Record<string, string | null>
    gradeLevel: number | null
    subjectId: string | null
    topicId: string | null
    subtopicId: string | null
    curriculumVersionId: string | null
    outcomeCode: string | null
  }
}

/**
 * Kör bağlamı kurar — allowlist alanları yalnız:
 * aday kimliği, ders adı, soru metni, seçenekler. Üretici önerisi
 * (doğru cevap) veya çözüm metni BAĞLAMA GİRMEZ.
 */
export function buildBulkBlindContext(
  task: BulkClaimedTask
): GateBlindContext {
  const context = task.blind_context
  const option = (value: string | null | undefined): string =>
    typeof value === "string" ? value : ""
  return {
    clientQuestionId: context.clientQuestionId,
    subjectName: context.subjectName,
    questionText: context.questionText,
    options: {
      A: option(context.options.A),
      B: option(context.options.B),
      C: option(context.options.C),
      D: option(context.options.D),
      E: option(context.options.E),
    },
  }
}

/** Görev rolünden çözücü/gözden geçiren numarası (1 veya 2). */
export function taskRoleNumber(
  task: Pick<BulkClaimedTask, "gate_role">
): 1 | 2 {
  return task.gate_role.endsWith("_2") ? 2 : 1
}

/**
 * Derlenen gönderim parametrelerini RPC'ye uygun adlandırılmış argüman
 * nesnesine çevirir. Değerler YALNIZ gerçek model yanıtından gelir.
 */
export function toGateRpcArgs(params: GateCliSubmitParams): {
  functionName: string
  args: Record<string, unknown>
} {
  if (params.gate === "answer") {
    return {
      functionName: "submit_answer_solver_result",
      args: {
        p_verification_run_id: params.p_verification_run_id,
        p_solver_number: params.p_solver_number,
        p_answer: params.p_answer,
        p_confidence: params.p_confidence,
        p_provider_name: params.p_provider_name,
        p_model_name: params.p_model_name,
        p_prompt_version: params.p_prompt_version,
        p_reasoning_summary: params.p_reasoning_summary,
        p_result: params.p_result,
      },
    }
  }

  if (params.gate === "curriculum") {
    return {
      functionName: "submit_curriculum_fit_review",
      args: {
        p_verification_run_id: params.p_verification_run_id,
        p_reviewer_number: params.p_reviewer_number,
        p_suggested_grade_level: params.p_suggested_grade_level,
        p_suggested_subject_id: params.p_suggested_subject_id,
        p_suggested_topic_id: params.p_suggested_topic_id,
        p_suggested_subtopic_id: params.p_suggested_subtopic_id,
        p_suggested_outcome_id: params.p_suggested_outcome_id,
        p_confidence_score: params.p_confidence_score,
        p_provider_name: params.p_provider_name,
        p_model_name: params.p_model_name,
        p_prompt_version: params.p_prompt_version,
        p_review_summary: params.p_review_summary,
        p_details: params.p_result,
      },
    }
  }

  return {
    functionName: "submit_question_quality_review",
    args: {
      p_quality_run_id: params.p_quality_run_id,
      p_reviewer_number: params.p_reviewer_number,
      p_language_score: params.p_language_score,
      p_scientific_accuracy_score: params.p_scientific_accuracy_score,
      p_clarity_score: params.p_clarity_score,
      p_option_quality_score: params.p_option_quality_score,
      p_age_grade_language_score: params.p_age_grade_language_score,
      p_overall_quality_score: params.p_overall_quality_score,
      p_ambiguous_wording: params.p_ambiguous_wording,
      p_multiple_correct_answer_risk: params.p_multiple_correct_answer_risk,
      p_no_correct_answer_risk: params.p_no_correct_answer_risk,
      p_misleading_option_risk: params.p_misleading_option_risk,
      p_confidence_score: params.p_confidence_score,
      p_provider_name: params.p_provider_name,
      p_model_name: params.p_model_name,
      p_prompt_version: params.p_prompt_version,
      p_review_summary: params.p_review_summary,
      p_metadata: params.p_result,
    },
  }
}

export type BulkFailureAction = "requeue" | "fail"

export interface BulkFailureDecision {
  action: BulkFailureAction
  errorCode: string
  errorMessage: string
}

/**
 * Hata politikası:
 * - Aynı hata için en fazla 3 deneme. Deneme hakkı varsa görev kuyruğa
 *   geri alınır (geri çekilme + gecikme).
 * - Hakkı bittiğinde görev "failed" olur; sonuç BAŞARI SAYILMAZ ve
 *   panelde teknik hata olarak görünür.
 */
export function decideTaskFailure(input: {
  errorCode: string
  errorMessage: string
  attemptCount: number
  maxAttempts?: number
}): BulkFailureDecision {
  const maxAttempts = input.maxAttempts ?? 3
  if (input.attemptCount < maxAttempts) {
    return {
      action: "requeue",
      errorCode: input.errorCode,
      errorMessage: input.errorMessage,
    }
  }
  return {
    action: "fail",
    errorCode:
      input.attemptCount >= maxAttempts
        ? "max_attempts_exceeded"
        : input.errorCode,
    errorMessage: input.errorMessage,
  }
}

/**
 * RPC gönderim guard'ının "zaten kayıtlı" imzalarını ayırt eder. Bu
 * imzalar migration 033/034/037'deki bilinen guard mesajlarıdır ve her
 * biri gönderimin gerçekten DB'ye kaydedildiğinin sunucu tarafı
 * kanıtıdır (guard, kaydı DB'de kontrol ederek fırlatılır). Sırf
 * "already" kelimesi geçen her hata idempotent başarı SAYILMAZ:
 * eşleşmeyen mesajlar normal hata politikasına (requeue/fail) gider.
 */
const DUPLICATE_SUBMIT_GUARD_PATTERNS: readonly RegExp[] = [
  /answer verification run is already finalized/i,
  /solver 1 result already exists/i,
  /solver 2 result already exists/i,
  /curriculum verification is already finalized/i,
  /quality review is already finalized/i,
  /result already recorded/i,
]

export function isDuplicateSubmitGuard(message: string): boolean {
  return DUPLICATE_SUBMIT_GUARD_PATTERNS.some((pattern) =>
    pattern.test(message)
  )
}
