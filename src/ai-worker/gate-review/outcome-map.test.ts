import { describe, expect, it } from "vitest"

import {
  parseOutcomeMap,
  resolveOutcome,
  resolveOutcomeDetailed,
  type ResolvedOutcome,
} from "./outcome-map.ts"

const UUID_A = "aaaaaaaa-0000-4000-8000-000000000001"
const UUID_B = "bbbbbbbb-0000-4000-8000-000000000002"
const UUID_C = "cccccccc-0000-4000-8000-000000000003"
const TOPIC_T = "a3090000-0000-4000-8000-000000000001"
const TOPIC_U = "a3090000-0000-4000-8000-000000000002"
const TOPIC_V = "a3100000-0000-4000-8000-000000000003"
const SUB_S: string | null = null

describe("parseOutcomeMap", () => {
  it("DB zengin biçimini [{code,outcome_id,topic_id,subtopic_id}] ayrıştırır", () => {
    const map = parseOutcomeMap([
      { code: " MAT.11.1.1 ", outcome_id: UUID_A, topic_id: TOPIC_T, subtopic_id: SUB_S },
      { code: "MAT.11.1.2", uuid: "bbbbbbbb-0000-4000-8000-000000000002" },
    ])
    expect(map.get("MAT.11.1.1")).toEqual({
      code: "MAT.11.1.1",
      outcomeId: UUID_A,
      topicId: TOPIC_T,
      subtopicId: null,
      gradeLevel: null,
    })
    expect(map.get("MAT.11.1.2")?.outcomeId).toBe(
      "bbbbbbbb-0000-4000-8000-000000000002"
    )
    expect(map.get("MAT.11.1.2")?.topicId).toBeNull()
  })

  it("eski Record<code, uuid> biçimini ayrıştırır (geriye dönük uyum)", () => {
    const map = parseOutcomeMap({ "MAT.9.1.1": UUID_A })
    expect(map.get("MAT.9.1.1")).toEqual({
      code: "MAT.9.1.1",
      outcomeId: UUID_A,
      topicId: null,
      subtopicId: null,
      gradeLevel: null,
    })
  })

  it("geçersiz girdileri atlar (boş kod, kodu olmayan kayıt)", () => {
    const map = parseOutcomeMap([
      { uuid: UUID_A },
      { code: "  ", outcome_id: UUID_A },
      "geçersiz",
      { code: "MAT.9.1.2" },
    ])
    expect(map.size).toBe(1)
    expect(map.get("MAT.9.1.2")?.outcomeId).toBeNull()
  })

  it("boş/bozuk girdide boş harita döner (fail-closed)", () => {
    expect(parseOutcomeMap(null).size).toBe(0)
    expect(parseOutcomeMap(undefined).size).toBe(0)
    expect(parseOutcomeMap(42).size).toBe(0)
  })
})

describe("resolveOutcome", () => {
  it("seçilen kazanımanın DB kökenli bağlamını döndürür", () => {
    const map = parseOutcomeMap([
      { code: "MAT.11.1.1", outcome_id: UUID_A, topic_id: TOPIC_T, subtopic_id: SUB_S },
    ])
    const resolved: ResolvedOutcome | null = resolveOutcome(map, "MAT.11.1.1")
    expect(resolved).toEqual({
      outcomeId: UUID_A,
      topicId: TOPIC_T,
      subtopicId: null,
    })
  })

  it("bilinmeyen kodda null döner (uydurma yok)", () => {
    const map = parseOutcomeMap([{ code: "MAT.11.1.1", outcome_id: UUID_A }])
    expect(resolveOutcome(map, "MAT.9.1.1")).toBeNull()
  })

  it("tekrar eden çatı kodunu kapsamsız ÇÖZMEZ (ilk görüleni seçmez)", () => {
    const map = parseOutcomeMap([
      { code: "TDE1.1", outcome_id: UUID_A, topic_id: TOPIC_T, grade_level: 9 },
      { code: "TDE1.1", outcome_id: UUID_B, topic_id: TOPIC_U, grade_level: 9 },
    ])
    expect(map.get("TDE1.1")).toBeUndefined()
    expect(map.ambiguousCodes.has("TDE1.1")).toBe(true)
    expect(resolveOutcome(map, "TDE1.1")).toBeNull()
  })
})

describe("resolveOutcomeDetailed — TDE kimlik sözleşmesi", () => {
  const map = parseOutcomeMap([
    { code: "TDE1.1", outcome_id: UUID_A, topic_id: TOPIC_T, grade_level: 9 },
    { code: "TDE1.1", outcome_id: UUID_B, topic_id: TOPIC_U, grade_level: 9 },
    { code: "TDE1.1", outcome_id: UUID_C, topic_id: TOPIC_V, grade_level: 10 },
  ])

  it("sınıf + tema kapsamı TEK satıra çözümler", () => {
    const result = resolveOutcomeDetailed(map, "TDE1.1", {
      gradeLevel: 9,
      topicId: TOPIC_U,
    })
    expect(result.status).toBe("resolved")
    if (result.status === "resolved") {
      expect(result.outcome.outcomeId).toBe(UUID_B)
      expect(result.outcome.topicId).toBe(TOPIC_U)
    }
  })

  it("kapsam yoksa belirsizdir; sessiz seçim yapılmaz", () => {
    const result = resolveOutcomeDetailed(map, "TDE1.1")
    expect(result.status).toBe("ambiguous")
    if (result.status === "ambiguous") expect(result.candidates).toBe(3)
  })

  it("yalnız sınıf verilirse aynı sınıfta kalan temalar belirsizdir", () => {
    const result = resolveOutcomeDetailed(map, "TDE1.1", { gradeLevel: 9 })
    expect(result.status).toBe("ambiguous")
    if (result.status === "ambiguous") expect(result.candidates).toBe(2)
  })

  it("kapsam dışı tema sessizce başka temaya bağlanmaz", () => {
    const result = resolveOutcomeDetailed(map, "TDE1.1", {
      gradeLevel: 9,
      topicId: TOPIC_V,
    })
    expect(result.status).toBe("scope_mismatch")
  })

  it("tek kodlu 5 ders girdisi kapsamsız da çözümlenir (davranış korunur)", () => {
    const legacy = parseOutcomeMap([
      { code: "MAT.9.1.1", outcome_id: UUID_A, topic_id: TOPIC_T, grade_level: 9 },
    ])
    const result = resolveOutcomeDetailed(legacy, "MAT.9.1.1")
    expect(result.status).toBe("resolved")
    if (result.status === "resolved") {
      expect(result.outcome.outcomeId).toBe(UUID_A)
    }
  })

  it("aynı DB satırı iki kez gelirse yanlış belirsizlik üretmez", () => {
    const tekrar = parseOutcomeMap([
      { code: "TDE1.1", outcome_id: UUID_A, topic_id: TOPIC_T, grade_level: 9 },
      { code: "TDE1.1", outcome_id: UUID_A, topic_id: TOPIC_T, grade_level: 9 },
    ])
    expect(tekrar.ambiguousCodes.size).toBe(0)
    const result = resolveOutcomeDetailed(tekrar, "TDE1.1", {
      gradeLevel: 9,
      topicId: TOPIC_T,
    })
    expect(result.status).toBe("resolved")
    if (result.status === "resolved") {
      expect(result.outcome.outcomeId).toBe(UUID_A)
    }
  })

  it("TEK girdili çatı kodu bile kapsamsız çözülmez (kısmi yükleme koruması)", () => {
    const kismi = parseOutcomeMap([
      { code: "TDE1.1", outcome_id: UUID_A, topic_id: TOPIC_T, grade_level: 9 },
    ])
    const result = resolveOutcomeDetailed(kismi, "TDE1.1")
    expect(result.status).toBe("ambiguous")
    if (result.status === "ambiguous") expect(result.candidates).toBe(1)
    expect(resolveOutcome(kismi, "TDE1.1")).toBeNull()
  })

  it("TEK girdili çatı kodu uyuşmayan kapsamda scope_mismatch verir", () => {
    const kismi = parseOutcomeMap([
      { code: "TDE1.1", outcome_id: UUID_A, topic_id: TOPIC_T, grade_level: 9 },
    ])
    expect(
      resolveOutcomeDetailed(kismi, "TDE1.1", { gradeLevel: 9, topicId: TOPIC_U }).status
    ).toBe("scope_mismatch")
    expect(
      resolveOutcomeDetailed(kismi, "TDE1.1", { gradeLevel: 10, topicId: TOPIC_T }).status
    ).toBe("scope_mismatch")
  })

  it("TEK girdili çatı kodu uyumlu kapsamda kendi satırına çözümlenir", () => {
    const kismi = parseOutcomeMap([
      { code: "TDE1.1", outcome_id: UUID_A, topic_id: TOPIC_T, grade_level: 9 },
    ])
    const result = resolveOutcomeDetailed(kismi, "TDE1.1", {
      gradeLevel: 9,
      topicId: TOPIC_T,
    })
    expect(result.status).toBe("resolved")
    if (result.status === "resolved") {
      expect(result.outcome.outcomeId).toBe(UUID_A)
      expect(result.outcome.topicId).toBe(TOPIC_T)
    }
  })

  it("sınıf kapsamı verildiğinde sınıfsız girdi eşleşme sayılmaz", () => {
    const sinifsiz = parseOutcomeMap([
      { code: "TDE1.1", outcome_id: UUID_A, topic_id: TOPIC_T },
    ])
    expect(
      resolveOutcomeDetailed(sinifsiz, "TDE1.1", { gradeLevel: 9, topicId: TOPIC_T }).status
    ).toBe("scope_mismatch")
  })
})
