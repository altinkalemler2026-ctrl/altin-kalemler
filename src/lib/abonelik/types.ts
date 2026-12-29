/**
 * AK-12 abonelik temeli — DTO tipleri (v1 ücretsiz; CLAUDE.md §Abonelik).
 *
 * Alan adları DB entitlement anahtarlarıyla (migration 200 CHECK kümesi)
 * birebir eşleşir; camelCase yalnız uygulama yüzeyinedir.
 */

export type Entitlements = {
  /** true = günlük/haftalık soru kotası uygulanmaz. */
  unlimitedPractice: boolean
  /** Gelişmiş istatistik panelleri. */
  advancedStats: boolean
  /** Premium liglere katılım. */
  premiumLeagues: boolean
  /** Ek kozmetikler. */
  extraCosmetics: boolean
  /** Premium soru setleri. */
  premiumQuestionSets: boolean
  /** Günlük soru limiti; -1 = sınırsız. */
  dailyQuestionLimit: number
  /** Günlük yarışma limiti; -1 = sınırsız. */
  competitionPerDay: number
}

export type SubscriptionSummary = {
  /** false = aktif abonelik kaydı yok = free plan (CLAUDE.md kuralı 1). */
  isSubscribed: boolean
  planSlug: string
  planName: string
  /** DB status; kayıt yoksa "free_default". */
  status: string
  startedAt: string | null
  expiresAt: string | null
  autoRenew: boolean
}
