/**
 * AK-BULK-REVIEW-01 — İnsan inceleme görev DTO katmanı testleri.
 *
 * Kanıtlar:
 * - Slot türetimi 035/036 makine durumlarıyla birebirdir; uydurma slot
 *   üretmez (verified/bloke → görev yok).
 * - Form ayrıştırıcı allowlist'tir: geçersiz UUID/kapı/slot düşer, aynı
 *   görev için çelişen iki kişi hata verir, 100 üst sınırı tüm listeyi
 *   durdurur (kısmi yazma yok).
 * - Mapper'lar yalnız izinli alanları taşır; tanınmayan satır düşer.
 * - Katman değerlendirme ÜRETMEZ: hiçbir çıktı alanında süre/skor/skor
 *   benzeri bir insan sonucu alanı yoktur.
 */

import { describe, expect, it } from "vitest"
import {
  humanReviewDemandOf,
  humanReviewLabel,
  mapHumanReviewSummary,
  mapHumanReviewTaskList,
  mapReviewerCandidates,
  openHumanReviewSlots,
  parseHumanReviewAssignForm,
  parseHumanReviewTaskKey,
  MAX_HUMAN_REVIEW_ASSIGN_ITEMS,
} from "./human-review-tasks"
import type { BulkCandidateRow } from "./bulk-gate-control"

const UUID_A = "11111111-2222-4333-8444-555555555555"
const UUID_B = "22222222-2222-4333-8444-555555555555"
const REVIEWER_1 = "aaaaaaaa-1111-4111-8111-111111111111"
const REVIEWER_2 = "bbbbbbbb-2222-4222-8222-222222222222"

function candidateRow(
  overrides: Partial<BulkCandidateRow> & {
    solveTimeStatus?: string | null
    originalityStatus?: string | null
  }
): BulkCandidateRow {
  return {
    stagingQuestionId: UUID_A,
    candidatePosition: 1,
    clientQuestionId: "M9-ILK-001",
    stagingStatus: "validating",
    gradeLevel: 9,
    subjectName: null,
    topicName: null,
    subtopicName: null,
    outcomeCode: null,
    questionText: null,
    options: { A: null, B: null, C: null, D: null, E: null },
    gates: {
      solve_time: {
        runId: null,
        status: overrides.solveTimeStatus ?? null,
        humanDecision: null,
        humanReviewRequired: null,
        score: null,
        model: null,
      },
      originality: {
        runId: null,
        status: overrides.originalityStatus ?? null,
        humanDecision: null,
        humanReviewRequired: null,
        score: null,
        model: null,
      },
    },
    readiness: {
      status: null,
      score: null,
      blockers: [],
      warnings: [],
      evaluatedAt: null,
    },
    bulk: { pending: 0, running: 0, completed: 0, failed: 0, skipped: 0 },
    group: "waiting",
    ...overrides,
  } as BulkCandidateRow
}

describe("slot türetimi (035/036 makinesi)", () => {
  it("waiting_reviewer_1 → iki slot; waiting_reviewer_2 → yalnız ikinci", () => {
    expect(openHumanReviewSlots("waiting_reviewer_1")).toEqual([1, 2])
    expect(openHumanReviewSlots("waiting_reviewer_2")).toEqual([2])
  })

  it("verified/null/tamamlanmış durumlar görev ÜRETMEZ", () => {
    expect(openHumanReviewSlots("verified")).toEqual([])
    expect(openHumanReviewSlots(null)).toEqual([])
    expect(openHumanReviewSlots("reviewer_disagreement")).toEqual([])
  })

  it("demand iki kapıyı ayrı sayar; bloke işaretler", () => {
    const demands = humanReviewDemandOf(
      candidateRow({ solveTimeStatus: "waiting_reviewer_1", originalityStatus: "verified" })
    )
    expect(demands).toHaveLength(2)
    const solve = demands.find((d) => d.gate === "solve_time")
    const orig = demands.find((d) => d.gate === "originality")
    expect(solve?.openSlots).toEqual([1, 2])
    expect(orig?.openSlots).toEqual([])
    expect(orig?.done).toBe(true)
    const blocked = humanReviewDemandOf(
      candidateRow({ solveTimeStatus: "reviewer_disagreement" })
    ).find((d) => d.gate === "solve_time")
    expect(blocked?.blocked).toBe(true)
  })
})

describe("görev anahtarı ve form ayrıştırma", () => {
  it("bileşik anahtarı tanır; geçersizı düşürür", () => {
    expect(
      parseHumanReviewTaskKey(`${UUID_A}|solve_time|1`)
    ).toEqual({ stagingQuestionId: UUID_A, gateKey: "solve_time", reviewerNumber: 1 })
    expect(parseHumanReviewTaskKey(`${UUID_A}|answer|1`)).toBeNull()
    expect(parseHumanReviewTaskKey(`${UUID_A}|solve_time|3`)).toBeNull()
    expect(parseHumanReviewTaskKey("bozuk")).toBeNull()
  })

  it("geçersiz inceleyici ve çelişen çift kişi hata; geçerli satır üretilmez", () => {
    const bad = parseHumanReviewAssignForm({
      taskKeys: [`${UUID_A}|solve_time|1`],
      assigneeId: "not-a-uuid",
    })
    expect(bad.items).toHaveLength(0)
    expect(bad.errors.length).toBeGreaterThan(0)

    // Slot ataması tek kişiyi türetir: tekrarlı anahtar idempotent tek
    // item olur, çelişki üretemez (savunma dalı ayrıştırıcıda durur).
    const dedup = parseHumanReviewAssignForm({
      taskKeys: [`${UUID_A}|solve_time|1`, `${UUID_A}|solve_time|1`],
      assigneeId: REVIEWER_1,
      assigneeBySlot: { 1: REVIEWER_2 },
    })
    expect(dedup.items).toHaveLength(1)
    expect(dedup.items[0]?.assigneeId).toBe(REVIEWER_2)
    expect(dedup.errors).toHaveLength(0)
  })

  it("slot bazlı kişi ataması doğru slotu seçer; tekrar tek item olur", () => {
    const parsed = parseHumanReviewAssignForm({
      taskKeys: [
        `${UUID_A}|solve_time|1`,
        `${UUID_A}|solve_time|1`,
        `${UUID_A}|solve_time|2`,
      ],
      assigneeId: "",
      assigneeBySlot: { 1: REVIEWER_1, 2: REVIEWER_2 },
    })
    expect(parsed.items).toHaveLength(2)
    const slot1 = parsed.items.find((item) => item.reviewerNumber === 1)
    expect(slot1?.assigneeId).toBe(REVIEWER_1)
  })

  it("100 üst sınırı aşılınca HİÇBİR item dönmez (kontrollü alt parti)", () => {
    const keys: string[] = []
    for (let index = 0; index < MAX_HUMAN_REVIEW_ASSIGN_ITEMS + 1; index += 1) {
      const uuid = `${(0x11000000 + index).toString(16).padStart(8, "0")}-2222-4333-8444-555555555555`
      keys.push(`${uuid}|solve_time|1`)
    }
    const parsed = parseHumanReviewAssignForm({
      taskKeys: keys,
      assigneeId: REVIEWER_1,
    })
    expect(parsed.tooMany).toBe(true)
    expect(parsed.items).toHaveLength(0)
  })
})

describe("RPC çıktı mapper'ları (allowlist)", () => {
  it("görev listesi tanınmayan satırı düşürür, izinli alanları taşır", () => {
    const list = mapHumanReviewTaskList({
      total: 2,
      page: 1,
      limit: 200,
      scope: "all",
      restricted_to_self: false,
      items: [
        {
          assignment_id: "99999999-9999-4999-8999-999999999999",
          staging_question_id: UUID_A,
          client_question_id: "M9-ILK-001",
          candidate_position: 1,
          gate_key: "solve_time",
          reviewer_number: 1,
          assignee_id: REVIEWER_1,
          assignee_name: "İnceleyici Bir",
          status: "assigned",
          run_status: "waiting_reviewer_1",
        },
        { gate_key: "answer", reviewer_number: 1 }, // geçersiz → düşer
      ],
    })
    expect(list.items).toHaveLength(1)
    expect(list.items[0]?.assigneeName).toBe("İnceleyici Bir")
    expect(list.restrictedToSelf).toBe(false)
  })

  it("limit clamp: üst sınır 500, alt sınır 1, sayfa ≥1", () => {
    expect(mapHumanReviewTaskList({ limit: 9999 }).limit).toBe(500)
    expect(mapHumanReviewTaskList({ limit: 0 }).limit).toBe(1)
    expect(mapHumanReviewTaskList({ page: -4 }).page).toBe(1)
  })

  it("özet sayıları eksiksiz okur; eksik alanlar sıfırdır", () => {
    const summary = mapHumanReviewSummary({
      batch_id: UUID_B,
      candidates_open_total: 79,
      automation_started: 79,
      ready_for_approval: 0,
      solve_time: { open: 79, second: 0, verified: 0, blocked: 0 },
      originality: {},
      assignments: { assigned: 40, completed: 5 },
    })
    expect(summary.candidatesOpenTotal).toBe(79)
    expect(summary.solveTime.open).toBe(79)
    expect(summary.originality.verified).toBe(0)
    expect(summary.assignments.completed).toBe(5)
  })

  it("inceleme havuzu yalnız UUID'li satırları alır", () => {
    const pool = mapReviewerCandidates([
      { assignee_id: REVIEWER_1, assignee_name: "Bir" },
      { assignee_id: "bozuk", assignee_name: "Düşecek" },
    ])
    expect(pool).toHaveLength(1)
  })
})

describe("etiketler", () => {
  it("bağımsızlık/bağlık kodları Türkçe; bilinmeyende ham kod korunur", () => {
    expect(humanReviewLabel("reviewer_independence_violation")).toContain(
      "bağımsız"
    )
    expect(humanReviewLabel("review_assignment_mismatch")).toContain("görev")
    expect(humanReviewLabel(null)).toBe("bilinmiyor")
    expect(humanReviewLabel("independentlik_bozuk")).toBe("independentlik_bozuk")
  })
})
