// @vitest-environment node
/**
 * WP-10 — Toplu kapı görevi saf yardımcı testleri.
 *
 * Kanıtlanan sözleşmeler:
 * - İçerik plan anından değiştiyse değişen alanlar raporlanır (fail-closed).
 * - Aynı hata için en fazla 3 deneme; hakkı bitince görev "failed" olur.
 * - Kör bağlam üretici önerisini (doğru cevap) İÇERMEZ.
 * - Gönderim parametreleri RPC imzalarına birebir eşlenir; provenance
 *   alanı doğru hedefe yazılır.
 */

import { describe, expect, it } from "vitest"
import {
  buildBulkBlindContext,
  compareContentSnapshots,
  decideTaskFailure,
  isDuplicateSubmitGuard,
  taskRoleNumber,
  toGateRpcArgs,
  type BulkClaimedTask,
} from "./bulk-gate-task"
import {
  GATE_PROMPT_VERSION,
  GATE_PROVIDER_NAME,
} from "./prompt-builder.ts"

/**
 * Testte kullanılan model kimliği. Üretimde model çalışma zamanında
 * `--model` ile gelir; sabitler (sağlayıcı/prompt sürümü) üretim
 * sözleşmesinden import edilir, kopyalanmaz.
 */
const TEST_MODEL_NAME = "opencode-go/glm-5.3-flash"

function snapshot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    question_text: "Soru metni",
    option_a: "1",
    option_b: "2",
    option_c: "3",
    option_d: "4",
    option_e: "5",
    proposed_correct_answer: "B",
    grade_level: 9,
    subject_id: "11111111-1111-4111-8111-111111111111",
    topic_id: "22222222-2222-4222-8222-222222222222",
    subtopic_id: null,
    solve_time_seconds: 120,
    curriculum_version_id: "33333333-3333-4333-8333-333333333333",
    ...overrides,
  }
}

function claimedTask(
  overrides: Partial<BulkClaimedTask> = {}
): BulkClaimedTask {
  return {
    task_id: "44444444-4444-4444-8444-444444444444",
    bulk_run_id: "55555555-5555-4555-8555-555555555555",
    staging_question_id: "66666666-6666-4666-8666-666666666666",
    candidate_position: 7,
    gate_key: "answer",
    gate_role: "solver_1",
    attempt_count: 1,
    gate_run_id: "77777777-7777-4777-8777-777777777777",
    content_snapshot: snapshot(),
    current_snapshot: snapshot(),
    model: TEST_MODEL_NAME,
    blind_context: {
      clientQuestionId: "M9-ILK-007",
      subjectName: "Matematik",
      questionText: "Soru metni",
      options: { A: "1", B: "2", C: "3", D: "4", E: "5" },
      gradeLevel: 9,
      subjectId: "11111111-1111-4111-8111-111111111111",
      topicId: "22222222-2222-4222-8222-222222222222",
      subtopicId: null,
      curriculumVersionId: "33333333-3333-4333-8333-333333333333",
      outcomeCode: "MAT.9.1.1",
    },
    ...overrides,
  }
}

describe("compareContentSnapshots", () => {
  it("aynı içerikte değişiklik bildirmez", () => {
    expect(compareContentSnapshots(snapshot(), snapshot())).toEqual([])
  })

  it("soru metni değiştiyse fail-closed için alanı raporlar", () => {
    const changed = compareContentSnapshots(
      snapshot(),
      snapshot({ question_text: "Değişmiş soru metni" })
    )
    expect(changed).toEqual(["question_text"])
  })

  it("seçenek değişikliğini de raporlar", () => {
    const changed = compareContentSnapshots(
      snapshot(),
      snapshot({ option_b: "20" })
    )
    expect(changed).toEqual(["option_b"])
  })

  it("eksik alan ile null alanı farklı saymaz", () => {
    const planned = snapshot()
    const current = snapshot()
    delete current.subtopic_id
    expect(compareContentSnapshots(planned, current)).toEqual([])
  })

  it("doğru cevap değişikliğini de yakalar", () => {
    const changed = compareContentSnapshots(
      snapshot(),
      snapshot({ proposed_correct_answer: "C" })
    )
    expect(changed).toEqual(["proposed_correct_answer"])
  })
})

describe("decideTaskFailure", () => {
  it("deneme hakkı varsa görevi kuyruğa geri alır", () => {
    const decision = decideTaskFailure({
      errorCode: "model_call_failed",
      errorMessage: "hata",
      attemptCount: 1,
    })
    expect(decision.action).toBe("requeue")
    expect(decision.errorCode).toBe("model_call_failed")
  })

  it("üçüncü denemede görevi teknik hatayla kapatır", () => {
    const decision = decideTaskFailure({
      errorCode: "model_call_failed",
      errorMessage: "hata",
      attemptCount: 3,
    })
    expect(decision.action).toBe("fail")
    expect(decision.errorCode).toBe("max_attempts_exceeded")
  })
})

describe("isDuplicateSubmitGuard", () => {
  it("RPC 'zaten kayıtlı' mesajını idempotent başarı olarak ayırt eder", () => {
    expect(isDuplicateSubmitGuard("Solver 1 result already exists.")).toBe(true)
    expect(isDuplicateSubmitGuard("RESULT ALREADY RECORDED")).toBe(true)
  })

  it("başka hata mesajlarını mükerrer saymaz", () => {
    expect(isDuplicateSubmitGuard("permission denied for table")).toBe(false)
    expect(isDuplicateSubmitGuard("Answer verification run not found.")).toBe(false)
  })
})

describe("buildBulkBlindContext", () => {
  it("kör bağlamda üretici önerisi bulunmaz", () => {
    const context = buildBulkBlindContext(claimedTask())
    expect(context.questionText).toBe("Soru metni")
    expect(context.options.B).toBe("2")
    expect(JSON.stringify(context)).not.toContain("proposed_correct_answer")
    // Doğru cevap harfi (B) seçenek değeri olarak sızmaz.
    expect(Object.values(context.options)).not.toContain("B")
  })

  it("eksik seçeneği boş metne çevirir", () => {
    const task = claimedTask()
    task.blind_context.options.D = null
    const context = buildBulkBlindContext(task)
    expect(context.options.D).toBe("")
  })
})

describe("taskRoleNumber", () => {
  it("ikinci adımı 2, ilk adımı 1 olarak çözer", () => {
    expect(taskRoleNumber({ gate_role: "solver_2" })).toBe(2)
    expect(taskRoleNumber({ gate_role: "solver_1" })).toBe(1)
    expect(taskRoleNumber({ gate_role: "reviewer_2" })).toBe(2)
    expect(taskRoleNumber({ gate_role: "reviewer_1" })).toBe(1)
  })
})

describe("toGateRpcArgs", () => {
  it("cevap kapısını 033 imzasına eşler", () => {
    const { functionName, args } = toGateRpcArgs({
      gate: "answer",
      p_verification_run_id: "run-1",
      p_solver_number: 2,
      p_answer: "B",
      p_confidence: 0.9,
      p_provider_name: GATE_PROVIDER_NAME,
      p_model_name: TEST_MODEL_NAME,
      p_prompt_version: GATE_PROMPT_VERSION,
      p_reasoning_summary: "özet",
      p_result: { provenance: true },
    })
    expect(functionName).toBe("submit_answer_solver_result")
    expect(args.p_solver_number).toBe(2)
    expect(args.p_result).toEqual({ provenance: true })
    expect(args.p_provider_name).toBe(GATE_PROVIDER_NAME)
    expect(args.p_model_name).toBe(TEST_MODEL_NAME)
    expect(args.p_prompt_version).toBe(GATE_PROMPT_VERSION)
  })

  it("müfredat kapısında provenance bilgisini p_details alanına yazar", () => {
    const { functionName, args } = toGateRpcArgs({
      gate: "curriculum",
      p_verification_run_id: "run-2",
      p_reviewer_number: 1,
      p_suggested_grade_level: 9,
      p_suggested_subject_id: "subject-1",
      p_suggested_topic_id: "topic-1",
      p_suggested_subtopic_id: "subtopic-1",
      p_suggested_outcome_id: "outcome-1",
      p_confidence_score: 0.8,
      p_provider_name: GATE_PROVIDER_NAME,
      p_model_name: TEST_MODEL_NAME,
      p_prompt_version: GATE_PROMPT_VERSION,
      p_review_summary: "özet",
      p_result: { provenance: true },
    })
    expect(functionName).toBe("submit_curriculum_fit_review")
    expect(args.p_details).toEqual({ provenance: true })
    expect(args.p_suggested_outcome_id).toBe("outcome-1")
    expect(args.p_suggested_topic_id).toBe("topic-1")
    expect(args.p_suggested_subtopic_id).toBe("subtopic-1")
    expect(args.p_provider_name).toBe(GATE_PROVIDER_NAME)
    expect(args.p_model_name).toBe(TEST_MODEL_NAME)
    expect(args.p_prompt_version).toBe(GATE_PROMPT_VERSION)
  })

  it("kalite kapısında provenance bilgisini p_metadata alanına yazar", () => {
    const { functionName, args } = toGateRpcArgs({
      gate: "quality",
      p_quality_run_id: "run-3",
      p_reviewer_number: 2,
      p_language_score: 0.9,
      p_scientific_accuracy_score: 0.9,
      p_clarity_score: 0.9,
      p_option_quality_score: 0.9,
      p_age_grade_language_score: 0.9,
      p_overall_quality_score: 0.9,
      p_ambiguous_wording: false,
      p_multiple_correct_answer_risk: false,
      p_no_correct_answer_risk: false,
      p_misleading_option_risk: false,
      p_confidence_score: 0.9,
      p_provider_name: GATE_PROVIDER_NAME,
      p_model_name: TEST_MODEL_NAME,
      p_prompt_version: GATE_PROMPT_VERSION,
      p_review_summary: "özet",
      p_result: { provenance: true },
    })
    expect(functionName).toBe("submit_question_quality_review")
    expect(args.p_metadata).toEqual({ provenance: true })
    expect(args.p_provider_name).toBe(GATE_PROVIDER_NAME)
    expect(args.p_model_name).toBe(TEST_MODEL_NAME)
    expect(args.p_prompt_version).toBe(GATE_PROMPT_VERSION)
  })
})
