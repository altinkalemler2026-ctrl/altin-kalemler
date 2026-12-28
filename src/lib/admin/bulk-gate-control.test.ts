import { describe, expect, it } from "vitest"
import {
  BULK_GROUP_ORDER,
  bulkCostNote,
  bulkRowBlockerReason,
  bulkRowGateSummary,
  groupBulkCandidates,
  isBulkApprovalEligible,
  mapBulkPlan,
  mapBulkStatusSnapshot,
  parseBulkCandidateIds,
  parseBulkGateSelection,
  type BulkCandidateRow,
  type BulkPlan,
} from "./bulk-gate-control"

/** Testlerde kullanılan asgari aday satırı. */
function candidateRow(
  overrides: Partial<BulkCandidateRow> = {}
): BulkCandidateRow {
  return {
    stagingQuestionId: "11111111-1111-4111-8111-111111111111",
    candidatePosition: 1,
    clientQuestionId: "M9-ILK-001",
    stagingStatus: "needs_review",
    gradeLevel: 9,
    subjectName: "Matematik",
    topicName: "Sayılar",
    subtopicName: "Tam sayılar",
    outcomeCode: "MAT.9.1.1",
    questionText: "Soru metni",
    options: { A: "1", B: "2", C: "3", D: "4", E: "5" },
    gates: {
      answer: {
        runId: null,
        status: null,
        humanDecision: null,
        humanReviewRequired: null,
        score: null,
        model: null,
      },
      curriculum: {
        runId: null,
        status: null,
        humanDecision: null,
        humanReviewRequired: null,
        score: null,
        model: null,
      },
      quality: {
        runId: null,
        status: null,
        humanDecision: null,
        humanReviewRequired: null,
        score: null,
        model: null,
      },
      solve_time: {
        runId: null,
        status: null,
        humanDecision: null,
        humanReviewRequired: null,
        score: null,
        model: null,
      },
      originality: {
        runId: null,
        status: null,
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
  }
}

describe("mapBulkStatusSnapshot", () => {
  it("aday satırlarını ve gruplarını güvenli biçimde haritalar", () => {
    const snapshot = mapBulkStatusSnapshot({
      runs: [{ id: "run-1", scope: "selection", status: "planned" }],
      tasks: [],
      task_counts: { pending: 2, running: 0, completed: 1, failed: 0, skipped: 0 },
      candidates: [
        {
          staging_question_id: "22222222-2222-4222-8222-222222222222",
          candidate_position: 41,
          group: "needs_fix",
          gates: {
            curriculum: {
              run_id: "run-abc",
              status: "topic_mismatch",
              human_review_required: true,
            },
          },
          readiness: { status: "human_review_required", score: 0.4 },
          bulk: { pending: 0, running: 0, completed: 1, failed: 0, skipped: 0 },
        },
        { candidate_position: "geçersiz" },
      ],
    })

    expect(snapshot.candidates).toHaveLength(1)
    expect(snapshot.candidates[0]!.candidatePosition).toBe(41)
    expect(snapshot.candidates[0]!.group).toBe("needs_fix")
    expect(snapshot.candidates[0]!.gates.curriculum?.status).toBe("topic_mismatch")
    expect(snapshot.candidates[0]!.readiness.score).toBe(0.4)
    expect(snapshot.taskCounts.pending).toBe(2)
    expect(snapshot.runs).toHaveLength(1)
  })

  it("tanımsız girdide boş ve güvenli sonuç döner", () => {
    const snapshot = mapBulkStatusSnapshot(null)
    expect(snapshot.candidates).toEqual([])
    expect(snapshot.tasks).toEqual([])
    expect(snapshot.runs).toEqual([])
    expect(snapshot.taskCounts.pending).toBe(0)
  })

  it("koşu-bazlı görev sayacını (migration 134 run_task_counts) okur; RPC vermezse null kalır", () => {
    const snapshot = mapBulkStatusSnapshot({
      runs: [
        {
          id: "run-134",
          status: "failed",
          run_task_counts: {
            pending: 0,
            running: 0,
            completed: 0,
            failed: 3,
            skipped: 0,
          },
        },
        { id: "run-eski", status: "planned" },
      ],
      candidates: [],
    })
    expect(snapshot.runs).toHaveLength(2)
    expect(snapshot.runs[0]!.runTaskCounts?.failed).toBe(3)
    expect(snapshot.runs[0]!.runTaskCounts?.completed).toBe(0)
    expect(snapshot.runs[1]!.runTaskCounts).toBeNull()
  })
})

describe("groupBulkCandidates", () => {
  it("adayları gruplar ve konuma göre sıralar", () => {
    const groups = groupBulkCandidates([
      candidateRow({ candidatePosition: 5, group: "waiting" }),
      candidateRow({ candidatePosition: 2, group: "waiting" }),
      candidateRow({ candidatePosition: 9, group: "ready_for_approval" }),
    ])

    expect(groups.waiting.map((row) => row.candidatePosition)).toEqual([2, 5])
    expect(groups.ready_for_approval).toHaveLength(1)
    expect(groups.needs_fix).toHaveLength(0)
    expect(BULK_GROUP_ORDER).toContain("technical_error")
  })
})

describe("bulkRowGateSummary", () => {
  it("beş kapıyı da okunur etiketle listeler", () => {
    const row = candidateRow()
    row.gates.curriculum = {
      runId: "r1",
      status: "verified",
      humanDecision: "correct_classification",
      humanReviewRequired: false,
      score: null,
      model: null,
    }

    const summary = bulkRowGateSummary(row)
    expect(summary).toHaveLength(5)
    expect(summary[1]!.label).toBe("Müfredat uyumu")
    expect(summary[1]!.statusLabel).toBe("Doğrulandı")
    expect(summary[0]!.statusLabel).toBe("Başlatılmadı")
    expect(summary[4]!.label).toBe("Özgünlük")
  })
})

describe("bulkRowBlockerReason", () => {
  it("teknik hatayı soru/ret hatası gibi göstermez", () => {
    const row = candidateRow({
      bulk: { pending: 0, running: 0, completed: 0, failed: 2, skipped: 0 },
    })
    const reason = bulkRowBlockerReason(row)
    expect(reason).toContain("teknik hata")
    expect(reason).not.toContain("Reddedildi")
  })

  it("deneme hakkı dolmuş (skipped) görevi teknik engel olarak gösterir", () => {
    const row = candidateRow({
      bulk: { pending: 0, running: 0, completed: 1, failed: 0, skipped: 2 },
    })
    const reason = bulkRowBlockerReason(row)
    expect(reason).toContain("deneme hakkı (3) doldu")
    expect(reason).toContain("İnsan incelemesi gerekir")
  })

  it("müfredat uyuşmazlığını engel nedeni olarak gösterir", () => {
    const row = candidateRow({ group: "needs_fix" })
    row.gates.curriculum = {
      runId: "r1",
      status: "topic_mismatch",
      humanDecision: null,
      humanReviewRequired: true,
      score: null,
      model: null,
    }
    expect(bulkRowBlockerReason(row)).toContain("Müfredat uyumu")
  })

  it("insan ölçümü gereken kapıları belirtir", () => {
    const row = candidateRow({ group: "human_pending" })
    for (const key of ["answer", "curriculum", "quality"]) {
      row.gates[key] = {
        runId: "r",
        status: "verified",
        humanDecision: null,
        humanReviewRequired: false,
        score: null,
        model: null,
      }
    }
    expect(bulkRowBlockerReason(row)).toContain("insan ölçümü gerekir")
  })

  it("hazırlık engellerini listeler", () => {
    const row = candidateRow({
      readiness: {
        status: "human_review_required",
        score: 0.4,
        blockers: ["question_quality_not_passed"],
        warnings: [],
        evaluatedAt: null,
      },
    })
    for (const key of Object.keys(row.gates)) {
      row.gates[key] = {
        runId: "r",
        status: "verified",
        humanDecision: null,
        humanReviewRequired: false,
        score: null,
        model: null,
      }
    }
    expect(bulkRowBlockerReason(row)).toContain("question_quality_not_passed")
  })

  it("her koşul sağlandığında nihai onay bekleniyor der", () => {
    const row = candidateRow({
      group: "ready_for_approval",
      readiness: {
        status: "ready_for_human_review",
        score: 1,
        blockers: [],
        warnings: [],
        evaluatedAt: null,
      },
    })
    for (const key of Object.keys(row.gates)) {
      row.gates[key] = {
        runId: "r",
        status: "verified",
        humanDecision: null,
        humanReviewRequired: false,
        score: 0.95,
        model: "model",
      }
    }
    expect(bulkRowBlockerReason(row)).toContain("nihai insan onayı bekliyor")
  })

  it("eksik otomatik kapıyı toplu kontrol bekliyor olarak gösterir", () => {
    const row = candidateRow({ group: "waiting" })
    expect(bulkRowBlockerReason(row)).toContain("Cevap doğrulama: başlatılmadı")
  })
})

describe("isBulkApprovalEligible", () => {
  const ready = candidateRow({
    group: "ready_for_approval",
    readiness: {
      status: "ready_for_human_review",
      score: 1,
      blockers: [],
      warnings: [],
      evaluatedAt: null,
    },
  })

  it("sözleşmeye uygun adayı kabul eder", () => {
    expect(isBulkApprovalEligible(ready)).toBe(true)
  })

  it("hazırlık skoru 1 olmayan adayı kabul etmez", () => {
    expect(
      isBulkApprovalEligible({
        ...ready,
        readiness: { ...ready.readiness, score: 0.9 },
      })
    ).toBe(false)
  })

  it("engel bulunan adayı kabul etmez", () => {
    expect(
      isBulkApprovalEligible({
        ...ready,
        readiness: { ...ready.readiness, blockers: ["x"] },
      })
    ).toBe(false)
  })

  it("staging durumu needs_review olmayan adayı kabul etmez", () => {
    expect(isBulkApprovalEligible({ ...ready, stagingStatus: "validating" })).toBe(
      false
    )
  })
})

describe("parseBulkGateSelection", () => {
  it("yalnız beyaz listedeki kapıları kabul eder", () => {
    expect(parseBulkGateSelection(["answer", "solve_time", "curriculum"])).toEqual([
      "answer",
      "curriculum",
    ])
    expect(parseBulkGateSelection([])).toEqual([])
  })
})

describe("parseBulkCandidateIds", () => {
  it("geçerli uuid'leri korur, diğerlerini eler", () => {
    const ids = parseBulkCandidateIds([
      "33333333-3333-4333-8333-333333333333",
      "geçersiz",
      "33333333-3333-4333-8333-333333333333",
    ])
    expect(ids).toEqual(["33333333-3333-4333-8333-333333333333"])
  })
})

describe("mapBulkPlan", () => {
  it("plan görevlerini ve atlama nedenlerini haritalar", () => {
    const plan = mapBulkPlan({
      batch_id: "44444444-4444-4444-8444-444444444444",
      scope: "filter",
      group_filter: "waiting",
      gates: ["answer"],
      batch_candidate_count: 79,
      selected_candidate_count: 76,
      tasks: [
        {
          staging_question_id: "55555555-5555-4555-8555-555555555555",
          candidate_position: 2,
          gate_key: "answer",
          gate_role: "solver_1",
          need_start: true,
        },
      ],
      skipped: [
        {
          staging_question_id: "66666666-6666-4666-8666-666666666666",
          candidate_position: 1,
          gate_key: "answer",
          reason_code: "already_completed",
        },
      ],
      human_queue: [{ staging_question_id: "x" }],
      planned_model_calls: 1,
      cost_estimate_status: "unavailable",
    })

    expect(plan.tasks).toHaveLength(1)
    expect(plan.tasks[0]!.needStart).toBe(true)
    expect(plan.skipped[0]!.reasonCode).toBe("already_completed")
    expect(plan.humanQueueCount).toBe(1)
    expect(plan.plannedModelCalls).toBe(1)
  })
})

describe("bulkCostNote", () => {
  it("güvenilir tahmin yokken sıfır maliyet varsaymaz", () => {
    const plan = {
      costEstimateStatus: "unavailable",
      costEstimateMinorUnits: null,
      costCurrency: null,
    } as BulkPlan
    expect(bulkCostNote(plan)).toContain("güvenilir değil")
    expect(bulkCostNote(plan)).not.toContain("0.00")
  })

  it("bilinen tahmini tutar olarak gösterir", () => {
    const plan = {
      costEstimateStatus: "known",
      costEstimateMinorUnits: 1250,
      costCurrency: "TRY",
    } as BulkPlan
    expect(bulkCostNote(plan)).toContain("12.50 TRY")
  })
})
