// @vitest-environment node
/**
 * AK-12 abonelik servis katmanı testleri.
 *
 * Kilit sözleşme: ÜCRETSİZ HER ZAMAN ÇALIŞIR — her hata/bozuk veri
 * yolu FREE_ENTITLEMENTS'a düşer, hiçbir koşul erişimi kilitlemez.
 */

import { describe, expect, it, vi } from "vitest"

import {
  FREE_ENTITLEMENTS,
  FREE_SUBSCRIPTION_SUMMARY,
  getEffectiveEntitlements,
  getMySubscription,
  normalizeEntitlements,
  normalizeSubscriptionSummary,
  type AbonelikClient,
} from "./service"

function fakeClient(rpcImpl: (name: string) => Promise<{ data: unknown; error: unknown }>) {
  return {
    rpc: vi.fn(async (name: string) => rpcImpl(name)),
  } as unknown as AbonelikClient
}

describe("normalizeEntitlements — allowlist + fail-open free", () => {
  it("geçersiz girdiler free varsayılanlara döner", () => {
    for (const raw of [null, undefined, 42, "free", [], true]) {
      expect(normalizeEntitlements(raw)).toEqual({ ...FREE_ENTITLEMENTS })
    }
  })

  it("bilinen boolean anahtarlar okunur, bilinmeyenler düşürülür", () => {
    const mapped = normalizeEntitlements({
      advanced_stats: true,
      premium_leagues: true,
      unknown_future_key: true,
    })
    expect(mapped.advancedStats).toBe(true)
    expect(mapped.premiumLeagues).toBe(true)
    expect(mapped.unlimitedPractice).toBe(FREE_ENTITLEMENTS.unlimitedPractice)
    expect("unknown_future_key" in mapped).toBe(false)
    expect(Object.keys(mapped).sort()).toEqual(
      [
        "advancedStats",
        "competitionPerDay",
        "dailyQuestionLimit",
        "extraCosmetics",
        "premiumLeagues",
        "premiumQuestionSets",
        "unlimitedPractice",
      ].sort()
    )
  })

  it("limitler yalnız -1 veya negatif olmayan tam sayı kabul eder", () => {
    const good = normalizeEntitlements({ daily_question_limit: -1, competition_per_day: 40 })
    expect(good.dailyQuestionLimit).toBe(-1)
    expect(good.competitionPerDay).toBe(40)

    for (const bad of [null, "500", 0.5, -2, NaN, Infinity]) {
      const mapped = normalizeEntitlements({ daily_question_limit: bad })
      expect(mapped.dailyQuestionLimit).toBe(FREE_ENTITLEMENTS.dailyQuestionLimit)
    }
  })

  it("boolean olmayan değer boolean varsayılana düşer", () => {
    const mapped = normalizeEntitlements({ advanced_stats: "true" })
    expect(mapped.advancedStats).toBe(false)
  })
})

describe("normalizeSubscriptionSummary — bozuk alanlar free default", () => {
  it("kayıt yoksa free_default özeti", () => {
    expect(normalizeSubscriptionSummary(null)).toEqual({ ...FREE_SUBSCRIPTION_SUMMARY })
  })

  it("aktif kayıt alanları taşınır", () => {
    const summary = normalizeSubscriptionSummary({
      is_subscribed: true,
      plan_slug: "premium",
      plan_name: "Premium",
      status: "active",
      started_at: "2026-12-01T00:00:00Z",
      expires_at: null,
      auto_renew: true,
    })
    expect(summary.isSubscribed).toBe(true)
    expect(summary.planSlug).toBe("premium")
    expect(summary.startedAt).toBe("2026-12-01T00:00:00Z")
    expect(summary.expiresAt).toBeNull()
    expect(summary.autoRenew).toBe(true)
  })

  it("eksik/çarpık tipler free varsayılanlarını korur", () => {
    const summary = normalizeSubscriptionSummary({
      is_subscribed: "yes",
      plan_slug: 7,
      plan_name: null,
      status: 12,
    })
    expect(summary.isSubscribed).toBe(false)
    expect(summary.planSlug).toBe("free")
    expect(summary.planName).toBe("Ücretsiz")
    expect(summary.status).toBe("free_default")
  })
})

describe("getEffectiveEntitlements / getMySubscription — hata yolları free'a düşer", () => {
  it("RPC hatası FREE_ENTITLEMENTS döndürür", async () => {
    const client = fakeClient(async () => ({ data: null, error: { message: "boom" } }))
    expect(await getEffectiveEntitlements(client)).toEqual({ ...FREE_ENTITLEMENTS })
  })

  it("RPC fırlatması da FREE_ENTITLEMENTS döndürür", async () => {
    const client = {
      rpc: vi.fn(async () => {
        throw new Error("network down")
      }),
    } as unknown as AbonelikClient
    expect(await getEffectiveEntitlements(client)).toEqual({ ...FREE_ENTITLEMENTS })
  })

  it("başarılı harita normalize edilerek döner", async () => {
    const client = fakeClient(async () => ({
      data: { daily_question_limit: -1, advanced_stats: true },
      error: null,
    }))
    const result = await getEffectiveEntitlements(client)
    expect(result.dailyQuestionLimit).toBe(-1)
    expect(result.advancedStats).toBe(true)
    expect(result.competitionPerDay).toBe(-1)
  })

  it("abonelik RPC hatası free_default özet döndürür", async () => {
    const client = fakeClient(async () => ({ data: null, error: { message: "boom" } }))
    expect(await getMySubscription(client)).toEqual({ ...FREE_SUBSCRIPTION_SUMMARY })
  })

  it("abonelik RPC'si doğru isimle çağrılır", async () => {
    const rpc = vi.fn(async (_name: string) => ({ data: null, error: null }))
    const client = { rpc } as unknown as AbonelikClient
    await getEffectiveEntitlements(client)
    await getMySubscription(client)
    expect(rpc.mock.calls.map((c) => c[0])).toEqual([
      "get_effective_entitlements",
      "get_my_subscription",
    ])
  })
})
