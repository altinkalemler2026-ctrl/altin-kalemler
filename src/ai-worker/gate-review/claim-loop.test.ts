// @vitest-environment node
/**
 * AK-QV-03B-PRE — claim döngüsü hedefli testleri (ağ/DB yok).
 *
 * Kanıtlanan sözleşmeler:
 * - --once + claim hatası: TEK deneme, yeniden deneme yok, çıkış kodu 1.
 * - --once + boş kuyruk: çıkış kodu 0, görev işlenmez.
 * - --once + başarılı görev: tek parti işlenir, çıkış kodu 0, uyku yok.
 * - Sürekli mod: claim hatası/boş kuyruk loglanır, pollMs ile YENİDEN
 *   denenir (mevcut davranış korunur).
 * - extractClaimedTasks savunmacıdır: bozuk yanıtlarda boş liste.
 */

import { describe, expect, it } from "vitest"
import {
  extractClaimedTasks,
  runClaimLoop,
  type ClaimLoopDeps,
  type ClaimResult,
} from "./claim-loop"

class StopLoop extends Error {
  constructor() {
    super("test-durdurma-işareti")
  }
}

type Kayit = {
  claimCalls: number
  sleepCalls: number
  sleepMs: number[]
  processed: unknown[][]
  logs: string[]
  errors: string[]
}

function harness(
  senaryo: Array<ClaimResult | "stop">,
  overrides: Partial<ClaimLoopDeps> = {}
): { deps: ClaimLoopDeps; kayit: Kayit } {
  const kayit: Kayit = {
    claimCalls: 0,
    sleepCalls: 0,
    sleepMs: [],
    processed: [],
    logs: [],
    errors: [],
  }
  let i = 0
  const deps: ClaimLoopDeps = {
    once: false,
    pollMs: 5000,
    claim: async () => {
      const adim = senaryo[Math.min(i, senaryo.length - 1)]
      i += 1
      kayit.claimCalls += 1
      if (adim === "stop") throw new StopLoop()
      return adim
    },
    handleTasks: async (tasks) => {
      kayit.processed.push([...tasks])
    },
    sleep: async (ms) => {
      kayit.sleepCalls += 1
      kayit.sleepMs.push(ms)
    },
    log: (m) => kayit.logs.push(m),
    logError: (m) => kayit.errors.push(m),
    ...overrides,
  }
  return { deps, kayit }
}

const gecerliGorev = { task_id: "gorev-1", candidate_position: 1 }

const doluSonuc: ClaimResult = {
  data: { claimed_count: 2, tasks: [gecerliGorev, null] },
  error: null,
}

const bosSonuc: ClaimResult = { data: { claimed_count: 0, tasks: [] }, error: null }

const hataliSonuc: ClaimResult = { data: null, error: "PGRST202: function yok" }

describe("runClaimLoop — --once modu", () => {
  it("claim hatasında yeniden denemez, kod 1 ile çıkar", async () => {
    const { deps, kayit } = harness([hataliSonuc, hataliSonuc, hataliSonuc], {
      once: true,
    })
    const rc = await runClaimLoop(deps)
    expect(rc).toBe(1)
    expect(kayit.claimCalls).toBe(1) // sonsuz döngü YOK
    expect(kayit.sleepCalls).toBe(0)
    expect(kayit.errors.some((m) => m.includes("claim_bulk_gate_tasks hatası"))).toBe(true)
    expect(kayit.errors.some((m) => m.includes("yeniden deneme yok"))).toBe(true)
  })

  it("boş kuyrukta kod 0 ile çıkar, görev işlenmez", async () => {
    const { deps, kayit } = harness([bosSonuc], { once: true })
    const rc = await runClaimLoop(deps)
    expect(rc).toBe(0)
    expect(kayit.logs.some((m) => m.includes("Kuyruk boş"))).toBe(true)
    expect(kayit.processed).toHaveLength(0)
    expect(kayit.claimCalls).toBe(1)
    expect(kayit.sleepCalls).toBe(0)
  })

  it("başarılı görevde tek parti işler, kod 0 ile çıkar", async () => {
    const { deps, kayit } = harness([doluSonuc, doluSonuc], { once: true })
    const rc = await runClaimLoop(deps)
    expect(rc).toBe(0)
    expect(kayit.claimCalls).toBe(1)
    expect(kayit.processed).toHaveLength(1)
    expect(kayit.processed[0]).toHaveLength(1) // null girdi elenmiş
    expect(kayit.sleepCalls).toBe(0)
  })
})

describe("runClaimLoop — sürekli mod (mevcut davranış)", () => {
  it("claim hatasında pollMs bekleyip yeniden dener", async () => {
    const { deps, kayit } = harness([hataliSonuc, hataliSonuc, "stop"])
    await expect(runClaimLoop(deps)).rejects.toBeInstanceOf(StopLoop)
    expect(kayit.claimCalls).toBe(3)
    expect(kayit.sleepCalls).toBe(2)
    expect(kayit.sleepMs).toEqual([5000, 5000])
    expect(kayit.errors.some((m) => m.includes("claim_bulk_gate_tasks hatası"))).toBe(true)
  })

  it("boş kuyrukta pollMs bekleyip döngüye devam eder", async () => {
    const { deps, kayit } = harness([bosSonuc, "stop"])
    await expect(runClaimLoop(deps)).rejects.toBeInstanceOf(StopLoop)
    expect(kayit.sleepCalls).toBe(1)
    expect(kayit.processed).toHaveLength(0)
  })

  it("başarılı partiden sonra döngüye devam eder (--once yok)", async () => {
    const { deps, kayit } = harness([doluSonuc, doluSonuc, "stop"])
    await expect(runClaimLoop(deps)).rejects.toBeInstanceOf(StopLoop)
    expect(kayit.processed).toHaveLength(2)
  })
})

describe("extractClaimedTasks — savunmacı çıkarım", () => {
  it("bozuk yanıtlarda boş liste döndürür", () => {
    expect(extractClaimedTasks(null)).toEqual([])
    expect(extractClaimedTasks("metin")).toEqual([])
    expect(extractClaimedTasks({})).toEqual([])
    expect(extractClaimedTasks({ tasks: "yok" })).toEqual([])
  })

  it("geçerli görevleri süzer, geçersiz girdileri atar", () => {
    const cikti = extractClaimedTasks({ tasks: [gecerliGorev, null, 42] })
    expect(cikti).toEqual([gecerliGorev])
  })
})
