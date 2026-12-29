/**
 * AK-12 abonelik servis katmanı — YALNIZ server tarafı.
 *
 * Ürün sözleşmesi (CLAUDE.md §Abonelik, kullanıcı kararı 2026-12-28:
 * ilk sürüm ÜCRETSİZ, ödeme yok):
 *  - Ücretsiz her zaman çalışır: RPC hatası, boş yanıt veya bozuk
 *    veri ASLA erişimi kilitlemez → FREE entitlement'lara düşer.
 *  - Kimlik parametre alınmaz; 201 RPC'leri auth.uid()'den türetir.
 *  - Özellik erişiminin tek kaynağı DB entitlement satırlarıdır;
 *    bu modül yalnız OKUR (yazma yolu service_role).
 *
 * Test edilebilirlik için istemci DI ile alınır (training/service.ts
 * kalıbı); Next.js sunucu tarafı gerçek istemciyi, testler sahtesini verir.
 */

import type { SupabaseClient } from "@supabase/supabase-js"

import type { Database } from "@/lib/supabase/types"

import type { Entitlements, SubscriptionSummary } from "./types"

export type AbonelikClient = SupabaseClient<Database>

/**
 * Free plan tohum değerlerinin (migration 200 seed) birebir aynası.
 * DB'ye hiç ulaşılamazsa uygulamanın güvenli varsayılanı budur —
 * 500/–1/false'ler mevcut FAZ9 davranışının kaydıdır, kapı sıkmaz.
 */
export const FREE_ENTITLEMENTS: Readonly<Entitlements> = {
  unlimitedPractice: false,
  advancedStats: false,
  premiumLeagues: false,
  extraCosmetics: false,
  premiumQuestionSets: false,
  dailyQuestionLimit: 500,
  competitionPerDay: -1,
}

export const FREE_SUBSCRIPTION_SUMMARY: Readonly<SubscriptionSummary> = {
  isSubscribed: false,
  planSlug: "free",
  planName: "Ücretsiz",
  status: "free_default",
  startedAt: null,
  expiresAt: null,
  autoRenew: false,
}

function readBoolean(raw: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const value = raw[key]
  return typeof value === "boolean" ? value : fallback
}

/** -1 (sınırsız) veya negatif olmayan tam sayı; diğer her şey fallback. */
function readLimit(raw: Record<string, unknown>, key: string, fallback: number): number {
  const value = raw[key]
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
    return fallback
  }
  if (value === -1 || value >= 0) return value
  return fallback
}

/**
 * DB jsonb haritasını güvenli DTO'ya çevirir. Bilinmeyen anahtarlar
 * düşürülür, hatalı tipli değerler free varsayılana döner (allowlist;
 * training/service.ts mapQuestionPayload kalıbı).
 */
export function normalizeEntitlements(raw: unknown): Entitlements {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ...FREE_ENTITLEMENTS }
  }

  const record = raw as Record<string, unknown>

  return {
    unlimitedPractice: readBoolean(record, "unlimited_practice", FREE_ENTITLEMENTS.unlimitedPractice),
    advancedStats: readBoolean(record, "advanced_stats", FREE_ENTITLEMENTS.advancedStats),
    premiumLeagues: readBoolean(record, "premium_leagues", FREE_ENTITLEMENTS.premiumLeagues),
    extraCosmetics: readBoolean(record, "extra_cosmetics", FREE_ENTITLEMENTS.extraCosmetics),
    premiumQuestionSets: readBoolean(
      record,
      "premium_question_sets",
      FREE_ENTITLEMENTS.premiumQuestionSets
    ),
    dailyQuestionLimit: readLimit(
      record,
      "daily_question_limit",
      FREE_ENTITLEMENTS.dailyQuestionLimit
    ),
    competitionPerDay: readLimit(
      record,
      "competition_per_day",
      FREE_ENTITLEMENTS.competitionPerDay
    ),
  }
}

function readNullableString(raw: Record<string, unknown>, key: string): string | null {
  const value = raw[key]
  return typeof value === "string" ? value : null
}

/** get_my_subscription jsonb → güvenli özet; bozuk/eksik alan free varsayılanı. */
export function normalizeSubscriptionSummary(raw: unknown): SubscriptionSummary {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ...FREE_SUBSCRIPTION_SUMMARY }
  }

  const record = raw as Record<string, unknown>
  const planSlug = readNullableString(record, "plan_slug") ?? FREE_SUBSCRIPTION_SUMMARY.planSlug
  const planName = readNullableString(record, "plan_name") ?? FREE_SUBSCRIPTION_SUMMARY.planName
  const status = readNullableString(record, "status") ?? FREE_SUBSCRIPTION_SUMMARY.status

  return {
    isSubscribed: readBoolean(record, "is_subscribed", false),
    planSlug,
    planName,
    status,
    startedAt: readNullableString(record, "started_at"),
    expiresAt: readNullableString(record, "expires_at"),
    autoRenew: readBoolean(record, "auto_renew", false),
  }
}

/**
 * Çağıran öğrencinin yürürlükte entitlement haritası.
 * Her hata yolunda FREE döner — ücretsiz erişim asla kesilmez.
 */
export async function getEffectiveEntitlements(client: AbonelikClient): Promise<Entitlements> {
  try {
    const { data, error } = await client.rpc("get_effective_entitlements")
    if (error) return { ...FREE_ENTITLEMENTS }
    return normalizeEntitlements(data)
  } catch {
    return { ...FREE_ENTITLEMENTS }
  }
}

/**
 * Öğrencinin kendi abonelik özeti (profil sayfası vb. için).
 * Hata yolunda free varsayılanı döner — gösterim amaçlı, kapı değildir.
 */
export async function getMySubscription(client: AbonelikClient): Promise<SubscriptionSummary> {
  try {
    const { data, error } = await client.rpc("get_my_subscription")
    if (error) return { ...FREE_SUBSCRIPTION_SUMMARY }
    return normalizeSubscriptionSummary(data)
  } catch {
    return { ...FREE_SUBSCRIPTION_SUMMARY }
  }
}
