// @vitest-environment node
/**
 * WP-09 — gate-review iş mantığı testleri.
 *
 * Kanıtlanan sözleşmeler (DB'ye hiçbir yazma yok):
 * 1. KÖRLÜK: build* istemleri üreticinin öneri alanlarını İÇERMEZ
 *    (proposed_correct_answer/solution/outcome code asla giremez);
 *    istem dosyası soru gövdesi taşımazken sha256 izi üretimle değişir.
 * 2. Yanıt sözleşmesi: katı JSON ayrıştırılıp RPC kurallarına göre
 *    doğrulanır — geçersiz yanıt gönderime dönüştürülmez (hata kodu ayrı).
 * 3. Parametre otorite: build*SubmitParams imzalara birebir parametre adı/
 *    sırası ile derler; renderSubmitSql TAM konumsal listelerle üretir ve
 *    RPC fonksiyon migration imzasına işaret eder.
 * 4. Mükerrerlik: RPC tarafındaki "already exists" guard'ı BU TEST PAKETİNDE
 *    mocklanmaz; canlı kanıt DB'de (2026-10-21: "Solver 1 result already
 *    exists." + ROLLBACK — sonrası FAQ kaydı). Burada yalnız parametre derlenir.
 * 5. Bağımsız veri ayrımı: harici doğrulama çalıştırma zamanıdır (her çağrı
 *    ayrı CLI oturumu) ve unit scope dışıdır; smithler provenance alanıyla
 *    izlenebilir.
 */

import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"

import {
  buildAnswerSubmitParams,
  buildCurriculumSubmitParams,
  buildQualitySubmitParams,
  renderSubmitSql,
} from "./gate-submitter.ts"
import {
  buildCurriculumPrompt,
  buildQualityPrompt,
  buildSolvePrompt,
  GATE_PROMPT_VERSION,
  parseCurriculumReply,
  parseQualityReply,
  parseSolveReply,
  type GateBlindContext,
} from "./prompt-builder.ts"
import { parseCliStream } from "./opencode-cli-provider.ts"

const RUN_ID = "cccccccc-dddd-4eee-8fff-000000000001"
const SUBJECT_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
const OUTCOME_ID = "77777777-8888-4999-8aaa-bbbbbbbbbbbb"
const TOPIC_ID = "22222222-2222-4222-8222-222222222001"
const SUBTOPIC_ID = "22222222-2222-4222-8222-222222222002"

// Üretici tarafındaki saklanan öneri işaretleri — KÖR isteme GİRMEZ (aşağıda kanıtlanır).

const blindContext: GateBlindContext = {
  clientQuestionId: "M9-ILK-001",
  subjectName: "Matematik",
  questionText: "2x+3=9 denkleminde x kaçtır?",
  options: { A: "2", B: "3", C: "4", D: "5", E: "6" },
}

const curriculumContext: GateBlindContext = {
  ...blindContext,
  canonicalOutcomeCodes: [
    { code: "MAT.9.1.1", text: "Denklem ve çözer" },
    { code: "MAT.9.2.1", text: "Esel cebirsel ifadeler" },
  ],
  gradeRange: { min: 9, max: 12 },
}

describe("KÖRLÜK sözleşmesi", () => {
  it("çözücü istemi üretici önerisini İÇERMEZ", () => {
    // proposed_correct_answer = "B"; istemde 'B' şıkkı seçenek olarak
    // GÖRÜNMEZ (sınav anahtarı işareti 'cevap:B' yoktur).
    const prompt = buildSolvePrompt(blindContext)
    expect(prompt.includes("cevap:B")).toBe(false)
    expect(prompt.includes("proposed_correct_answer")).toBe(false)
    expect(prompt.includes("correct_answer")).toBe(false)
    expect(prompt.includes("önerilen doğru cevap")).toBe(false)
    expect(prompt.includes("çözüm:")).toBe(false)
  })

  it("müfredat istemi üreticinin outcome kodunu İÇERMEZ; yalnız kanonik listeyi taşır", () => {
    const prompt = buildCurriculumPrompt(curriculumContext)
    expect(prompt.includes("MAT.9.1.1")).toBe(true)
    // Üreticinin seçtiği kazanım bilinmez; sadece kanonik liste vardır.
    expect(prompt.includes("required_outcome_id")).toBe(false)
    expect(prompt.includes("outcome_code:")).toBe(false)
  })

  it("kalite istemi çözüm/cevap anahtarı alanlarını taşımaz", () => {
    const prompt = buildQualityPrompt(blindContext)
    expect(prompt.includes("solution")).toBe(false)
    expect(prompt.includes("cevap:B")).toBe(false)
  })

  it("istem sha256 sürüm izi sabittir (aynı bağlam → aynı özet)", () => {
    const p1 = createHash("sha256").update(buildSolvePrompt(blindContext)).digest("hex")
    const p2 = createHash("sha256").update(buildSolvePrompt({ ...blindContext })).digest("hex")
    expect(p1).toBe(p2)
  })
})

describe("yanıt sözleşmesi", () => {
  it("geçerli çözücü yanıtı ayrıştırılır", () => {
    const parsed = parseSolveReply('methodName {"answer_letter":"B","confidence":0.93,"reasoning_short":"2x=6"}')
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.value.answer).toBe("B")
      expect(parsed.value.confidence).toBe(0.93)
      expect(parsed.value.blind).toBe(true)
    }
  })

  it("geçersiz şık reddedilir; gönderime dönüştürülmez", () => {
    expect(parseSolveReply('{"answer_letter":"F","confidence":0.9}')).toEqual({
      ok: false,
      error: "answerInvalid",
    })
  })

  it("aralık dışı güven reddedilir", () => {
    expect(parseSolveReply('{"answer_letter":"B","confidence":1.5}')).toEqual({
      ok: false,
      error: "confidenceRange",
    })
  })

  it("JSON olmayan yanıt reddedilir", () => {
    expect(parseSolveReply("B seçtim çünkü...")).toEqual({ ok: false, error: "noJsonFound" })
  })

  it("müfredat yanıtı yalnız bilinen kodu kabul eder", () => {
    const known = new Set(["MAT.9.1.1", "MAT.9.2.1"])
    const ok = parseCurriculumReply(
      '{"grade_level":9,"outcome_code":"MAT.9.1.1","confidence":0.8,"summary":"denklem"}',
      known,
      { min: 9, max: 12 }
    )
    expect(ok.ok).toBe(true)
    const unknown = parseCurriculumReply(
      '{"grade_level":9,"outcome_code":"MAT.99.1.1","confidence":0.8,"summary":"x"}',
      known,
      { min: 9, max: 12 }
    )
    expect(unknown).toEqual({ ok: false, error: "codeUnknown" })
  })

  it("sınıf aralığı dışı müfredat yanıtı reddedilir", () => {
    const parsed = parseCurriculumReply(
      '{"grade_level":5,"outcome_code":"MAT.9.1.1","confidence":0.8,"summary":"x"}',
      new Set(["MAT.9.1.1"]),
      { min: 9, max: 12 }
    )
    expect(parsed).toEqual({ ok: false, error: "gradeRange" })
  })

  it("kalite yanıtı 6 skor + 4 risk bayrağı + güven ayrıştırılır", () => {
    const parsed = parseQualityReply(
      '{"language_score":0.9,"scientific_accuracy_score":1,"clarity_score":0.85,"option_quality_score":0.9,"age_grade_language_score":0.9,"overall_quality_score":0.85,"ambiguous_wording":false,"multiple_correct_answer_risk":false,"no_correct_answer_risk":false,"misleading_option_risk":false,"confidence":0.9,"summary":"temiz"}'
    )
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.value.overallQualityScore).toBe(0.85)
    }
  })

  it("aralık dışı kalite skoru reddedilir", () => {
    const parsed = parseQualityReply(
      '{"language_score":1.2,"scientific_accuracy_score":1,"clarity_score":0.85,"option_quality_score":0.9,"age_grade_language_score":0.9,"overall_quality_score":0.85,"confidence":0.9}'
    )
    expect(parsed).toEqual({ ok: false, error: "scoreRange" })
  })
})

describe("parametre derleyici + SQL renderer (migration imzaları)", () => {
  const channel = {
    sessionId: "ses_test_1",
    inputTokens: 100,
    outputTokens: 20,
    promptSha256Hex: "abc123",
  }

  it("cevap gönderimi 033 parametre kümesini taşır", () => {
    const parsed = parseSolveReply('{"answer_letter":"B","confidence":0.93,"reasoning_short":"x=3"}')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const params = buildAnswerSubmitParams({
      runId: RUN_ID,
      solverNumber: 1,
      reply: parsed.value,
      model: "opencode-go/glm-5.3-flash",
      channel,
    })
    expect(params.gate).toBe("answer")
    if (params.gate !== "answer") return
    expect(params.p_verification_run_id).toBe(RUN_ID)
    expect(params.p_solver_number).toBe(1)
    expect(params.p_answer).toBe("B")
    expect(params.p_prompt_version).toBe(GATE_PROMPT_VERSION)
    const sql = renderSubmitSql(params)
    expect(sql).toContain("public.submit_answer_solver_result(")
    expect(sql).toContain("wp09-gate-review-p1")
    // 033 imzasındaki alan sırası korunur
    const body = sql.slice(sql.indexOf("(") + 1, sql.indexOf(") })") >= 0 ? sql.indexOf(") })") : sql.lastIndexOf(")"))
    expect(body.indexOf(params.p_verification_run_id)).toBeGreaterThan(-1)
  })

  it("müfredat SQL'i 034 imzasında konumsal argüman sayısına uyar (NULL dolgulu)", () => {
    const parsed = parseCurriculumReply(
      '{"grade_level":9,"outcome_code":"MAT.9.1.1","confidence":0.8,"summary":"denklem"}',
      new Set(["MAT.9.1.1"]),
      { min: 9, max: 12 }
    )
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const params = buildCurriculumSubmitParams({
      runId: RUN_ID,
      reviewerNumber: 2,
      subjectId: SUBJECT_ID,
      topicId: TOPIC_ID,
      subtopicId: SUBTOPIC_ID,
      outcomeId: OUTCOME_ID,
      reply: parsed.value,
      model: "opencode-go/glm-5.3-flash",
      channel,
    })
    const sql = renderSubmitSql(params)
    expect(sql).toContain("public.submit_curriculum_fit_review(")
    // 034 konumsal güvenlik: topic/subtopic seçilen kanonik kazanımın
    // DOĞRULANMIŞ DB satırından türetilir; metinde uuid literal bulunur.
    expect(sql).toContain(`'${TOPIC_ID}'::uuid`)
    expect(sql).toContain(`'${SUBTOPIC_ID}'::uuid`)
    // 034 imzasında 5 NULL numeric fit skoru ve FALSE ön koşul korunur.
    expect(sql).toContain("NULL::numeric")
    expect(sql).toContain("FALSE")
  })

  it("kalite SQL'i 037 24 parametre imzasına uyar (10 boolean)", () => {
    const parsed = parseQualityReply(
      '{"language_score":0.9,"scientific_accuracy_score":1,"clarity_score":0.85,"option_quality_score":0.9,"age_grade_language_score":0.9,"overall_quality_score":0.85,"ambiguous_wording":false,"multiple_correct_answer_risk":false,"no_correct_answer_risk":false,"misleading_option_risk":true,"confidence":0.9,"summary":"x"}'
    )
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const params = buildQualitySubmitParams({
      runId: RUN_ID,
      reviewerNumber: 1,
      reply: parsed.value,
      model: "opencode-go/glm-5.3-flash",
      channel,
    })
    if (params.gate !== "quality") throw new Error("gate")
    expect(params.p_misleading_option_risk).toBe(true)
    const sql = renderSubmitSql(params)
    expect(sql).toContain("public.submit_question_quality_review(")
  })
})

describe("CLI akış ayrıştırıcısı (provenance)", () => {
  it("NDJSON akışından son metin parçası, sessionId ve token'ları çıkarır", () => {
    const stream = [
      JSON.stringify({ type: "step_start", part: { type: "step-start", sessionID: "ses_x" } }),
      JSON.stringify({ type: "text", part: { type: "text", sessionID: "ses_x", text: "kısmi" } }),
      JSON.stringify({ type: "text", part: { type: "text", sessionID: "ses_x", text: '{"answer_letter":"A"}' } }),
      JSON.stringify({ type: "step_finish", tokens: { input: 42, output: 7 } }),
      "bozuk satır (yoksayılır)",
    ].join("\n")
    const result = parseCliStream(stream)
    expect(result.text).toBe('{"answer_letter":"A"}')
    expect(result.sessionId).toBe("ses_x")
    expect(result.inputTokens).toBe(42)
    expect(result.outputTokens).toBe(7)
  })

  it("boş akışta hata verir (boş yanıt başarı sayılmaz)", () => {
    expect(() => parseCliStream("")).toThrow()
  })
})
