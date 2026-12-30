import Link from "next/link"
import type { ReactElement, ReactNode } from "react"

import { AkademiCrest } from "@/components/student/AkademiCrest"
import { Badge } from "@/components/ui/Badge"
import { Card } from "@/components/ui/Card"
import { EmptyState } from "@/components/ui/EmptyState"
import { Progress } from "@/components/ui/Progress"
import type {
  AttemptTrendDay,
  DimensionSummaryRow,
  PriorityTopicDto,
  ReasonCode,
} from "@/lib/analytics/types"
import {
  LOW_SUCCESS_THRESHOLD,
  STRONG_SUCCESS_THRESHOLD,
} from "@/lib/analytics/types"

/** Ürün kararı: günlük hedef, tek antrenman seansı (10 soru) ile eşdeğerdir. */
export const DAILY_GOAL_ATTEMPTS = 10

/** reason_codes -> doğal Türkçe etiket (UI'da yalnız bu etiketler görünür). */
export const REASON_LABELS: Record<ReasonCode, string> = {
  LOW_SUCCESS: "Başarı oranı düşük",
  LOW_REPEAT_SUCCESS: "Tekrar başarısı düşük",
  STALE_TOPIC: "Uzun süredir çalışılmadı",
  INSUFFICIENT_DATA: "Yeterli veri yok",
}

export interface DailyGoalState {
  attempted: number
  goal: number
  percent: number
}

/**
 * Trend verisinden bugünün satırını bulur (UTC takvim günü).
 * Trend satırları bugün dahil azalara sıralıdır; yine de gün eşleşmesi
 * deterministik olarak doğrulanır.
 */
export function todayTrendRow(
  trend: AttemptTrendDay[],
  referenceNow: number
): AttemptTrendDay | null {
  const today = new Date(referenceNow).toISOString().slice(0, 10)

  for (const row of trend) {
    if (row.day === today) return row
  }
  return null
}

/** Gerçek trend verisinden günlük hedef durumu; sahte değer üretmez. */
export function computeDailyGoal(
  trend: AttemptTrendDay[],
  referenceNow: number,
  goal: number = DAILY_GOAL_ATTEMPTS
): DailyGoalState {
  const row = todayTrendRow(trend, referenceNow)
  const attempted = row ? Math.max(0, row.total) : 0
  const safeGoal = goal > 0 ? goal : 1
  const percent = Math.min(100, Math.round((attempted / safeGoal) * 100))

  return { attempted, goal: safeGoal, percent }
}

export interface OutcomeProgress {
  total: number
  withEvidence: number
  mastered: number
  developing: number
  weak: number
  insufficient: number
  averageSuccessRate: number
}

/**
 * Kazanım (outcome) kapsamındaki gerçek satırlardan ilerleme özeti.
 * Sınıflandırma, topic priority ile AYNI ürün eşiklerini kullanır:
 * STRONG >= 70, LOW < 40 (analytics/types sabitleri).
 */
export function computeOutcomeProgress(
  rows: DimensionSummaryRow[]
): OutcomeProgress | null {
  const outcomes = rows.filter((row) => row.scopeType === "outcome")
  if (outcomes.length === 0) return null

  let mastered = 0
  let developing = 0
  let weak = 0
  let insufficient = 0
  let rateSum = 0

  for (const row of outcomes) {
    if (row.total < 1) {
      insufficient += 1
      continue
    }
    rateSum += row.successRate
    if (row.successRate >= STRONG_SUCCESS_THRESHOLD) mastered += 1
    else if (row.successRate < LOW_SUCCESS_THRESHOLD) weak += 1
    else developing += 1
  }

  const withEvidence = outcomes.length - insufficient

  return {
    total: outcomes.length,
    withEvidence,
    mastered,
    developing,
    weak,
    insufficient,
    averageSuccessRate:
      withEvidence > 0 ? Math.round(rateSum / withEvidence) : 0,
  }
}

/**
 * Hedefli tekrar önerisi: rank-1 topic ve yalnız gerçek pozitif öncelik
 * skoruna sahipse. Veri yoksa null (UI boş durum gösterir).
 */
export function topRepeatSuggestion(
  priorities: PriorityTopicDto[]
): PriorityTopicDto | null {
  const first = priorities.find((p) => p.priorityRank === 1) ?? priorities[0]

  if (!first || first.priorityScore <= 0) return null

  return first
}

/**
 * AK-21 — Ders bölgeleri: YALNIZ dashboard'a zaten gelen gerçek kazanım
 * satırlarından türetilir; yeni sorgu/sahte ders/sahte yüzde üretilmez.
 */
export interface SubjectRegionRow {
  subjectId: string
  subjectName: string
  outcomeCount: number
  attemptedCount: number
  averageSuccessRate: number | null
}

export function computeSubjectRegions(
  rows: DimensionSummaryRow[]
): SubjectRegionRow[] {
  const bySubject = new Map<string, DimensionSummaryRow[]>()

  for (const row of rows) {
    if (row.scopeType !== "outcome" || !row.subjectId || !row.subjectName) {
      continue
    }
    const list = bySubject.get(row.subjectId) ?? []
    list.push(row)
    bySubject.set(row.subjectId, list)
  }

  const regions: SubjectRegionRow[] = []
  for (const [subjectId, list] of bySubject) {
    const attempted = list.filter((r) => r.total >= 1)
    const averageSuccessRate =
      attempted.length > 0
        ? Math.round(
            attempted.reduce((sum, r) => sum + r.successRate, 0) /
              attempted.length
          )
        : null
    regions.push({
      subjectId,
      subjectName: list[0].subjectName as string,
      outcomeCount: list.length,
      attemptedCount: attempted.length,
      averageSuccessRate,
    })
  }

  return regions.sort((a, b) => a.subjectName.localeCompare(b.subjectName, "tr"))
}

/** Akademi bölüm dili: gerçek ders adına eklenen sunum eki (veri değil). */
const BOLUM_SUFFIX: Record<string, string> = {
  Matematik: "Atölyesi",
  Türkçe: "Kütüphanesi",
  "Türk Dili ve Edebiyatı": "Kütüphanesi",
  Fizik: "Deney Alanı",
  Kimya: "Laboratuvarı",
  Biyoloji: "Laboratuvarı",
  Tarih: "Arşivi",
  Coğrafya: "Arşivi",
  Edebiyat: "Sahnesi",
  İngilizce: "Kulübü",
}

export function academySectionName(subjectName: string): string {
  const suffix = BOLUM_SUFFIX[subjectName]
  return suffix ? `${subjectName} ${suffix}` : `${subjectName} Bölümü`
}

/* ---------- Akademi arması ve arena ikonları (dekoratif, aria-hidden) ---------- */

function ArenaIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="4.5" />
      <circle cx="12" cy="12" r="1" />
    </svg>
  )
}

function RepeatArenaIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 12a9 9 0 1 0 3-6.7M3 4v5h5" />
    </svg>
  )
}

function StadiumIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <ellipse cx="12" cy="12" rx="10" ry="6.5" />
      <path d="M2 12c0 3.6 4.5 6.5 10 6.5S22 15.6 22 12M12 5.5v13" />
    </svg>
  )
}

function PathIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="5" cy="19" r="2.2" />
      <circle cx="12" cy="10" r="2.2" />
      <circle cx="19" cy="5" r="2.2" />
      <path d="M7 17.5C9 14 10 13 12 11m2.2-1.5c1.6-1.4 2.7-2.3 4.6-3.3" strokeDasharray="2.5 3" />
    </svg>
  )
}

function LeagueIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3l2.5 5.5L20 9l-4 4 1 6-5-3-5 3 1-6-4-4 5.5-.5z" />
    </svg>
  )
}

function MedalIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="9" r="6" />
      <path d="M8.5 14.5 7 22l5-3 5 3-1.5-7.5" />
    </svg>
  )
}

/** Gerçek günlük hedef yüzdesi için SVG halkası (dekorasyon değil, gerçek oran). */
function GoalRing({ percent, done }: { percent: number; done: boolean }) {
  const r = 34
  const c = 2 * Math.PI * r
  const offset = c - (c * Math.min(100, Math.max(0, percent))) / 100
  return (
    <svg width="88" height="88" viewBox="0 0 88 88" aria-hidden="true" className="shrink-0">
      <circle cx="44" cy="44" r={r} fill="none" stroke="rgba(255,255,255,0.14)" strokeWidth="8" />
      <circle
        cx="44"
        cy="44"
        r={r}
        fill="none"
        stroke={done ? "var(--color-gold-300)" : "var(--color-teal-600)"}
        strokeWidth="8"
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={offset}
        transform="rotate(-90 44 44)"
        className="transition-[stroke-dashoffset] duration-500 motion-reduce:transition-none"
      />
      <text x="44" y="49" textAnchor="middle" className="fill-white text-[16px] font-bold">
        {percent}%
      </text>
    </svg>
  )
}

/* ---------- Kart çerçeveleri ---------- */

function ArenaCard({
  href,
  title,
  desc,
  footer,
  status,
  Icon,
}: {
  href: string
  title: string
  desc: string
  footer: string
  status?: ReactNode
  Icon: (props: { className?: string }) => ReactElement
}) {
  return (
    <Link
      href={href}
      className="group relative flex flex-col overflow-hidden rounded-2xl border border-border bg-surface p-5 shadow-card transition hover:border-teal-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
    >
      <span aria-hidden="true" className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-navy-900 via-gold-500 to-teal-600" />
      <span className="flex items-center gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-navy-100 text-navy-900">
          <Icon className="h-5 w-5" />
        </span>
        <h2 className="text-base font-bold text-ink">{title}</h2>
      </span>
      <p className="mt-3 text-sm text-ink-muted">{desc}</p>
      <div className="mt-2">{status}</div>
      <span className="mt-auto pt-3 text-sm font-bold text-teal-700">
        {footer} <span aria-hidden="true">→</span>
      </span>
    </Link>
  )
}

export interface StudentHomeProps {
  nickname: string
  gradeLevel: number
  priorities: PriorityTopicDto[]
  trend7: AttemptTrendDay[]
  outcomeRows: DimensionSummaryRow[]
  referenceNow: number
  analyticsError: string | null
  /** Faz 10: seçili karakterin adı; yoksa hiçbir şey gösterilmez. */
  avatarName?: string | null
}

export default function StudentHome({
  nickname,
  gradeLevel,
  priorities,
  trend7,
  outcomeRows,
  referenceNow,
  analyticsError,
  avatarName = null,
}: StudentHomeProps) {
  const dailyGoal = computeDailyGoal(trend7, referenceNow)
  const outcomeProgress = computeOutcomeProgress(outcomeRows)
  const suggestion = topRepeatSuggestion(priorities)
  const regions = computeSubjectRegions(outcomeRows)

  // Sonraki aksiyon: yalnız gerçek veriden türetilir; sahte görev yok.
  const nextAction = suggestion
    ? {
        href: suggestion.subjectId
          ? `/tekrar/${suggestion.subjectId}`
          : "/tekrar",
        label: "Tekrara geç",
        detail: `${suggestion.topicName} için hedefli tekrar seni bekliyor.`,
      }
    : dailyGoal.attempted > 0
      ? {
          href: "/training",
          label: "Antrenmana devam et",
          detail: "Günlük hedefin yarıda; birkaç soru kaldı.",
        }
      : {
          href: "/training",
          label: "İlk antrenmanını başlat",
          detail: "On soruluk bir setle Arenaya ilk adımını at.",
        }

  const goalDone = dailyGoal.attempted >= dailyGoal.goal

  return (
    <section aria-labelledby="home-title" className="space-y-6">
      <h1 id="home-title" className="sr-only">
        Öğrenci ana sayfası
      </h1>

      {/* ---------- 1. HERO — BUGÜNÜN GÖREVİ ---------- */}
      <div className="relative overflow-hidden rounded-3xl bg-navy-900 p-6 text-white sm:p-8">
        <AkademiCrest className="pointer-events-none absolute -right-6 -top-8 h-44 w-44 text-white/5" />
        <AkademiCrest className="pointer-events-none absolute -bottom-10 right-16 hidden h-32 w-32 text-gold-300/10 sm:block" />

        <div className="relative flex flex-col gap-6 lg:flex-row lg:items-center">
          <div className="flex items-center gap-4">
            <span className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl border-2 border-gold-500 bg-navy-800 text-xl font-black text-gold-300" aria-hidden="true">
              {(avatarName ?? nickname).slice(0, 1).toLocaleUpperCase("tr-TR")}
            </span>
            <div className="min-w-0">
              <p className="text-sm font-medium text-navy-100">
                ALTIN KALEMLER AKADEMİSİ
              </p>
              <p className="mt-1 break-words text-2xl font-bold sm:text-3xl">
                Hoş geldin, {nickname}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Badge variant="gold">{gradeLevel}. Sınıf</Badge>
                {avatarName && (
                  <span className="rounded-full border border-white/20 px-2.5 py-0.5 text-xs font-semibold text-navy-100">
                    <span className="sr-only">Karakterin: </span>
                    {avatarName}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-1 flex-col gap-4 sm:flex-row sm:items-center lg:justify-end">
            <div className="flex items-center gap-4 rounded-2xl bg-white/5 p-4">
              <GoalRing percent={dailyGoal.percent} done={goalDone} />
              <div className="min-w-0">
                <p className="text-sm font-bold text-gold-300">Günlük Hedef</p>
                {dailyGoal.attempted === 0 ? (
                  <p className="mt-1 text-sm text-navy-100">
                    Bugün henüz soru çözmedin. Günlük hedefin {dailyGoal.goal} soru.
                  </p>
                ) : (
                  <p className="mt-1 text-sm text-white">
                    Bugün {dailyGoal.attempted} soru çözdün; hedefin{" "}
                    {dailyGoal.goal} soru.
                  </p>
                )}
              </div>
            </div>

            <div className="rounded-2xl bg-white/5 p-4 sm:max-w-xs">
              <p className="text-sm font-bold text-gold-300">Sonraki adım</p>
              <p className="mt-1 text-sm text-navy-100">{nextAction.detail}</p>
              <Link
                href={nextAction.href}
                className="mt-3 inline-flex min-h-11 items-center rounded-xl bg-teal-600 px-4 text-sm font-bold text-white transition hover:bg-teal-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-300"
              >
                {nextAction.label}
              </Link>
            </div>
          </div>
        </div>
      </div>

      {analyticsError && (
        <div
          role="alert"
          aria-live="assertive"
          className="rounded-xl border border-warning-900 bg-warning-100 px-4 py-3 text-sm text-warning-900"
        >
          Çalışma önerileri şu anda yüklenemedi. {analyticsError}
        </div>
      )}

      {/* ---------- 2. ARENA SEÇİMİ ---------- */}
      <div>
        <div className="mb-3 flex items-center gap-2">
          <h2 className="text-lg font-bold text-ink">Arena Seçimi</h2>
          <span aria-hidden="true" className="h-px flex-1 bg-gradient-to-r from-gold-500 to-transparent" />
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          <ArenaCard
            href="/training"
            Icon={ArenaIcon}
            title="Antrenmana Başla"
            desc="On soruluk setlerle konularını tek başına çalış; puanı sunucu hesaplar."
            footer="Arenaya gir"
          />
          <ArenaCard
            href="/tekrar"
            Icon={RepeatArenaIcon}
            title="Tekrar Arenası"
            desc="Geçmiş konular aralıklı tekrar setleriyle pekişir."
            footer="Tekrara geç"
            status={
              suggestion ? (
                <Badge variant="gold">Odak: {suggestion.topicName}</Badge>
              ) : (
                <Badge>Henüz tekrar adayı yok</Badge>
              )
            }
          />
          <ArenaCard
            href="/competition"
            Icon={StadiumIcon}
            title="Yarışma Stadyumu"
            desc="Beş soruluk düellolar; eşleşme ve kota durumu yarışma ekranında canlı gösterilir."
            footer="Yarışmaya Katıl"
          />
        </div>
      </div>

      {/* ---------- 3. DERS BÖLGELERİ ---------- */}
      <div>
        <div className="mb-3 flex items-center gap-2">
          <h2 className="text-lg font-bold text-ink">Ders Bölgeleri</h2>
          <span aria-hidden="true" className="h-px flex-1 bg-gradient-to-r from-teal-600 to-transparent" />
        </div>

        {regions.length === 0 ? (
          <EmptyState
            icon={<ArenaIcon className="h-8 w-8" />}
            title="Bölgeler henüz keşfedilmedi"
            description="Antrenman çözdükçe çalıştığın dersler burada Akademi bölgeleri olarak görünecek."
            action={
              <Link
                href="/training"
                className="inline-flex min-h-11 items-center rounded-xl bg-navy-800 px-4 text-sm font-semibold text-white transition hover:bg-navy-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
              >
                Bölümleri keşfet
              </Link>
            }
          />
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label="Ders bölgeleri">
            {regions.map((region) => (
              <li key={region.subjectId}>
                <Link
                  href={`/training/${region.subjectId}`}
                  className="flex min-h-11 h-full flex-col gap-2 rounded-2xl border border-border bg-surface p-4 shadow-card transition hover:border-teal-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
                >
                  <span className="text-sm font-bold text-ink">
                    {academySectionName(region.subjectName)}
                  </span>
                  {region.averageSuccessRate === null ? (
                    <Badge>Henüz başlanmadı</Badge>
                  ) : (
                    <span className="text-xs text-ink-muted">
                      Ortalama başarı %{region.averageSuccessRate} ·{" "}
                      {region.attemptedCount}/{region.outcomeCount} kazanım
                    </span>
                  )}
                  <span className="mt-auto pt-1 text-xs font-bold text-teal-700">
                    Bölgeye git <span aria-hidden="true">→</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* ---------- 4. YOLCULUK, LİG VE ROZETLER ---------- */}
      <div className="grid gap-4 md:grid-cols-3">
        <Card padding="sm">
          <div className="flex items-center gap-3">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-teal-100 text-teal-700">
              <PathIcon className="h-5 w-5" />
            </span>
            <h2 className="text-base font-bold text-ink">Akademi Yolculuğu</h2>
          </div>
          {outcomeProgress === null ? (
            <div className="mt-4">
              <EmptyState
                title="Kazanım verisi yok"
                description="İlk kazanımını açmak için antrenmana başla; ilerleme yolun burada çizilecek."
                className="px-4 py-6"
              />
            </div>
          ) : (
            <div className="mt-4">
              <Progress
                label="Ortalama kazanım başarısı"
                value={outcomeProgress.averageSuccessRate}
                max={100}
              />
              <p className="mt-2 text-sm text-ink-muted">
                {outcomeProgress.total} kazanım: {outcomeProgress.mastered}{" "}
                güçlü, {outcomeProgress.developing} gelişmekte,{" "}
                {outcomeProgress.weak} zayıf
                {outcomeProgress.insufficient > 0
                  ? `, ${outcomeProgress.insufficient} için veri yok`
                  : ""}
                .
              </p>
              <Link
                href="/ilerleme"
                className="mt-3 inline-flex min-h-11 items-center text-sm font-bold text-teal-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
              >
                Yolculuğu gör <span aria-hidden="true">→</span>
              </Link>
            </div>
          )}
        </Card>

        <Card padding="sm">
          <div className="flex items-center gap-3">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-navy-100 text-navy-900">
              <LeagueIcon className="h-5 w-5" />
            </span>
            <h2 className="text-base font-bold text-ink">Lig</h2>
          </div>
          <p className="mt-3 text-sm text-ink-muted">
            Sezon, üyeliğin ve sıralaman canlı olarak lig ekranında gösterilir.
          </p>
          <Link
            href="/league"
            className="mt-4 inline-flex min-h-11 items-center rounded-xl border border-border px-4 text-sm font-semibold text-ink transition hover:bg-surface-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
          >
            Ligimi gör <span aria-hidden="true">→</span>
          </Link>
        </Card>

        <Card padding="sm">
          <div className="flex items-center gap-3">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-gold-100 text-navy-900">
              <MedalIcon className="h-5 w-5" />
            </span>
            <h2 className="text-base font-bold text-ink">Rozetler</h2>
          </div>
          <p className="mt-3 text-sm text-ink-muted">
            Kazandığın rozetler Rozet Duvarı&apos;nda listelenir; burada rozet
            sayısı uydurulmaz.
          </p>
          <Link
            href="/rozetler"
            className="mt-4 inline-flex min-h-11 items-center rounded-xl border border-border px-4 text-sm font-semibold text-ink transition hover:bg-surface-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
          >
            Rozet Duvarı <span aria-hidden="true">→</span>
          </Link>
        </Card>
      </div>

      {/* ---------- 5. HEDEFLİ TEKRAR ÖNERİSİ ---------- */}
      <Card>
        <h2 className="font-semibold text-ink">Hedefli Tekrar Önerisi</h2>

        {suggestion === null ? (
          <div className="mt-4">
            <EmptyState
              title="Şimdilik tekrar önerisi yok"
              description="İlk antrenmanını tamamladığında zayıf konuların için öneri burada görünür."
            />
          </div>
        ) : (
          <div className="mt-4">
            <p className="text-base font-semibold text-ink">
              {suggestion.topicName}
            </p>

            {suggestion.subjectName && (
              <p className="mt-1 text-sm text-ink-muted">
                {suggestion.subjectName} · Başarı oranı{" "}
                {Math.round(suggestion.successRate)}% · {suggestion.totalAttempts}{" "}
                deneme
              </p>
            )}

            <div className="mt-3 flex flex-wrap gap-2">
              {suggestion.reasonCodes.map((code) => (
                <Badge key={code} variant="gold">
                  {REASON_LABELS[code] ?? code}
                </Badge>
              ))}
            </div>

            <div className="mt-4">
              <Link
                href={
                  suggestion.subjectId
                    ? `/training/${suggestion.subjectId}`
                    : "/training"
                }
                className="inline-flex min-h-11 items-center rounded-xl bg-navy-800 px-4 py-2 text-sm font-semibold text-white transition hover:bg-navy-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
              >
                Bu konuda çalış
              </Link>
            </div>
          </div>
        )}
      </Card>
    </section>
  )
}
