import Link from "next/link"
import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import {
  loadDashboardMetrics,
} from "@/lib/admin/admin-dashboard"
import {
  ADMIN_CANDIDATE_BATCHES_MESSAGES,
  ADMIN_DASHBOARD_MESSAGES,
  ADMIN_NAV_ITEMS,
} from "@/lib/admin/admin-panel-messages"
import {
  canAccessAdminNavItem,
  collectAdminNavPermissionCodes,
} from "@/lib/admin/admin-nav"
import { countUsers } from "@/lib/admin/admin-users"
import { listCandidateQuestionBatches } from "@/lib/admin/candidate-batches"
import {
  getOperasyonSagligi,
  guvenliOperasyonSagligi,
  OPERASYON_MESSAGES,
  sureMetni,
} from "@/lib/admin/operasyon"
import { listAuditLog } from "@/lib/admin/audit-log"

type PermissionRpc = (
  functionName: "teacher_review_admin_has_permission",
  args: { p_permission_code: string },
) => Promise<{ data: boolean | null; error: { message: string } | null }>

/**
 * AK-17 — Yönetici Özeti.
 *
 * Önceki sürüm ana menü izin tablosunun BAYAT bir kopyasını taşıyordu;
 * artık tek kaynak `lib/admin/admin-nav.ts`'tir (Roller / Yarışmalar /
 * Operasyon / Üretim Talepleri de bu yüzden görünür).
 *
 * Veri politikası (AK-17 zorunlu kuralı): yalnız MEVCUT salt-okunur
 * okuyucular kullanılır; hiçbir bölüm sahte sayı üretmez. Zaman serisi /
 * kasa doluluk / SLA toplulaştırmaları sunucu RPC'lerinde bulunmadığı için
 * buralarda dürüst "veri yok" kartı basılır (backend kararı bekliyor).
 * Her bölüm bağımsız hataya dayanır; bir bölüm çökerse diğerleri çalışır.
 */

const DURUM_TONE: Record<string, string> = {
  received: "bg-gray-100 text-gray-700",
  validating: "bg-blue-100 text-blue-800",
  validated: "bg-emerald-100 text-emerald-800",
  partially_valid: "bg-amber-100 text-amber-800",
  ingested: "bg-teal-100 text-teal-800",
  rejected: "bg-rose-100 text-rose-800",
  failed: "bg-rose-100 text-rose-800",
}

function durumEtiketi(status: string): string {
  const labels: Record<string, string | undefined> =
    ADMIN_CANDIDATE_BATCHES_MESSAGES.statusLabels
  return labels[status] ?? status
}

export default async function AdminDashboardPage() {
  const supabase = await createClient()

  const { data: userData } = await supabase.auth.getUser()
  if (!userData.user) {
    redirect("/login")
  }

  const rpc = supabase.rpc.bind(supabase) as unknown as PermissionRpc
  const permissionCodes = new Set<string>([
    "questions.view",
    ...collectAdminNavPermissionCodes(),
  ])

  const permissionEntries = await Promise.all(
    Array.from(permissionCodes).map(async (code) => {
      const result = await rpc("teacher_review_admin_has_permission", {
        p_permission_code: code,
      })
      return [code, result.error === null && result.data === true] as const
    }),
  )
  const permissions: Record<string, boolean> = {}
  for (const [code, allowed] of permissionEntries) {
    permissions[code] = allowed
  }

  if (permissions["questions.view"] !== true) {
    redirect("/dashboard")
  }

  // Menü + bölüm görünürlüğü tek kaynaktan (admin-nav) gelir.
  const visibleNavItems = ADMIN_NAV_ITEMS.filter((item) =>
    canAccessAdminNavItem(item.href, permissions),
  )
  const canManageUsers = permissions["users.manage"] === true
  const canSeeBatches = canAccessAdminNavItem(
    "/admin/candidate-batches",
    permissions,
  )
  const canSeeTalepler = canAccessAdminNavItem(
    "/admin/uretim-talepleri",
    permissions,
  )
  const canSeeOperasyon = canAccessAdminNavItem(
    "/admin/operasyon",
    permissions,
  )
  const canSeeAudit = permissions["audit.view"] === true

  const [metrics, userCount, batchPage, saglik, auditPage] = await Promise.all([
    loadDashboardMetrics(),
    canManageUsers ? countUsers() : Promise.resolve(null),
    canSeeBatches
      ? listCandidateQuestionBatches(1).catch(() => null)
      : Promise.resolve(null),
    // canSeeOperasyon zaten admin-nav'daki ai.manage∨questions.approve∨audit.view
    // eşlemesidir (hasOperasyonPermission ile aynı küme); yeniden RPC sorulmaz.
    canSeeOperasyon
      ? getOperasyonSagligi()
          .then((s) => guvenliOperasyonSagligi(s))
          .catch(() => null)
      : Promise.resolve(undefined),
    canSeeAudit
      ? listAuditLog({}, 1).catch(() => null)
      : Promise.resolve(null),
  ])

  // Paket durum dağılımı: yalnız bu sayfadaki paketler üzerinden (dürüst etiket).
  const durumDagilim = new Map<string, number>()
  if (batchPage && batchPage.status === "ok") {
    for (const batch of batchPage.items) {
      const key = batch.status ?? "bilinmiyor"
      durumDagilim.set(key, (durumDagilim.get(key) ?? 0) + 1)
    }
  }
  const dagilimToplam = batchPage && batchPage.status === "ok"
    ? batchPage.items.length
    : 0
  const batchErrored = batchPage === null || batchPage.status === "error"

  // AK-17: `saglik` null | undefined | (test/istisna verisinde) eksik
  // alanlı olabilir; tüm erişimler null güvenli. null durumunda bölüm
  // aşağıda güvenli hata metnini, undefined durumunda gizlilik ipucunu
  // gösterir — sayfa hiçbir koşulda çökmez.
  const hatalar = saglik?.hatalar
  const hatalarToplam = hatalar
    ? (hatalar.ai_job_hata ?? 0) +
      (hatalar.gate_gorev_hata ?? 0) +
      (hatalar.denetim_kalem_hata ?? 0) +
      (hatalar.dagitim_hata ?? 0)
    : 0
  const bayatCalisan = saglik?.calisanlar
    ? saglik.calisanlar.filter((c) => c?.canli !== true).length
    : 0
  const yasAi = saglik?.yas?.ai_job ?? null
  const yasGate = saglik?.yas?.gate_gorev ?? null
  const yasDenetim = saglik?.yas?.denetim_kalem ?? null
  const yaslarSaglam =
    yasAi !== null || yasGate !== null || yasDenetim !== null

  return (
    <main className="min-h-screen bg-gray-50 p-4 sm:p-8">
      <div className="mx-auto max-w-5xl">
        <div className="mb-6">
          <h1 className="text-3xl font-bold text-gray-900">
            {ADMIN_DASHBOARD_MESSAGES.title}
          </h1>
          <p className="mt-2 text-gray-600">
            {ADMIN_DASHBOARD_MESSAGES.subtitle}
          </p>
        </div>

        <section
          aria-label="Özet metrikler"
          className="mb-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
        >
          <MetricCard
            label={ADMIN_DASHBOARD_MESSAGES.publishedQuestions}
            value={metrics.published.value}
            hint={ADMIN_DASHBOARD_MESSAGES.publishedQuestionsHint}
            breakdown={metrics.publishedByExamTrack.breakdown}
          />
          <MetricCard
            label={ADMIN_DASHBOARD_MESSAGES.stagingQuestions}
            value={metrics.staging.value}
          />
          <MetricCard
            label={ADMIN_DASHBOARD_MESSAGES.reviewQueue}
            value={metrics.reviewQueue.value}
          />

          {canManageUsers && (
            <Link
              href="/admin/users"
              className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm hover:bg-gray-50"
            >
              <h2 className="text-sm font-semibold text-gray-500 uppercase">
                {ADMIN_DASHBOARD_MESSAGES.usersCount}
              </h2>
              {userCount === null ? (
                <p className="mt-2 text-sm text-amber-800">
                  {ADMIN_DASHBOARD_MESSAGES.metricUnavailable}
                </p>
              ) : (
                <p className="mt-1 text-3xl font-bold text-gray-900">
                  {userCount.toLocaleString("tr-TR")}
                </p>
              )}
            </Link>
          )}

          {canSeeBatches && (
            <Link
              href="/admin/candidate-batches"
              className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm hover:bg-gray-50"
            >
              <h2 className="text-sm font-semibold text-gray-500 uppercase">
                {ADMIN_CANDIDATE_BATCHES_MESSAGES.totalPackagesMetric}
              </h2>
              {batchErrored ? (
                <p className="mt-2 text-sm text-amber-800">
                  {ADMIN_DASHBOARD_MESSAGES.pipelineUnavailable}
                </p>
              ) : (
                <p className="mt-1 text-3xl font-bold text-gray-900">
                  {(batchPage?.total ?? 0).toLocaleString("tr-TR")}
                </p>
              )}
            </Link>
          )}
        </section>

        {/* Üretim / yayın akışı — gerçek sayaçlar, sahte trend yok */}
        <div className="mb-8 grid gap-4 lg:grid-cols-2">
          {canSeeBatches && (
            <section
              aria-label={ADMIN_DASHBOARD_MESSAGES.pipelineTitle}
              className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm"
            >
              <h2 className="text-sm font-semibold uppercase text-gray-500">
                {ADMIN_DASHBOARD_MESSAGES.pipelineTitle}
              </h2>
              {batchErrored ? (
                <p className="mt-3 text-sm text-amber-800">
                  {ADMIN_DASHBOARD_MESSAGES.pipelineUnavailable}
                </p>
              ) : dagilimToplam === 0 ? (
                <p className="mt-3 text-sm text-gray-600">
                  {ADMIN_CANDIDATE_BATCHES_MESSAGES.empty}
                </p>
              ) : (
                <ul className="mt-3 space-y-2">
                  {[...durumDagilim.entries()].map(([status, adet]) => (
                    <li key={status} className="flex items-center gap-3">
                      <span
                        title={status}
                        className={`inline-flex w-44 shrink-0 items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${DURUM_TONE[status] ?? "bg-gray-100 text-gray-700"}`}
                      >
                        {durumEtiketi(status)}
                      </span>
                      <span
                        aria-hidden="true"
                        className="h-2 flex-1 overflow-hidden rounded-full bg-gray-100"
                      >
                        <span
                          className="block h-full rounded-full bg-teal-600"
                          style={{
                            width: `${Math.round((adet / dagilimToplam) * 100)}%`,
                          }}
                        />
                      </span>
                      <span className="w-8 text-right text-sm font-bold tabular-nums">
                        {adet}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-3 text-xs text-gray-400">
                {ADMIN_DASHBOARD_MESSAGES.pipelinePageHint}
              </p>
            </section>
          )}

          <section
            aria-label={ADMIN_DASHBOARD_MESSAGES.operasyonSectionTitle}
            className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold uppercase text-gray-500">
                {ADMIN_DASHBOARD_MESSAGES.operasyonSectionTitle}
              </h2>
              {canSeeOperasyon && (
                <Link
                  href="/admin/operasyon"
                  className="text-sm font-medium text-teal-700 hover:underline"
                >
                  {OPERASYON_MESSAGES.title} →
                </Link>
              )}
            </div>
            {saglik === undefined ? (
              <p className="mt-3 text-sm text-gray-600">
                {ADMIN_DASHBOARD_MESSAGES.operasyonHiddenHint}
              </p>
            ) : saglik === null ? (
              <p className="mt-3 text-sm text-amber-800">
                {OPERASYON_MESSAGES.loadError}
              </p>
            ) : (
              <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
                <div className="rounded-xl bg-gray-50 px-4 py-3">
                  <dt className="text-xs text-gray-500">
                    {ADMIN_DASHBOARD_MESSAGES.operasyonErrorCount}
                  </dt>
                  <dd className="mt-1 text-2xl font-bold text-gray-900 tabular-nums">
                    {hatalarToplam}
                  </dd>
                </div>
                <div className="rounded-xl bg-gray-50 px-4 py-3">
                  <dt className="text-xs text-gray-500">
                    {ADMIN_DASHBOARD_MESSAGES.operasyonDeadWorker}
                  </dt>
                  <dd className="mt-1 text-2xl font-bold text-gray-900 tabular-nums">
                    {bayatCalisan}
                  </dd>
                </div>
                <div className="rounded-xl bg-gray-50 px-4 py-3">
                  <dt className="text-xs text-gray-500">
                    {OPERASYON_MESSAGES.yasTitle}
                  </dt>
                  <dd className="mt-1 text-sm font-semibold text-gray-900">
                    {yasAi !== null && `AI: ${sureMetni(yasAi)}`}
                    {yasGate !== null && ` · Kapı: ${sureMetni(yasGate)}`}
                    {yasDenetim !== null &&
                      ` · Denetim: ${sureMetni(yasDenetim)}`}
                    {!yaslarSaglam && "—"}
                  </dd>
                </div>
              </dl>
            )}
          </section>
        </div>

        {/* Dürüst "veri yok" kartları: backend kararı bekleyen bölümler */}
        <div className="mb-8 grid gap-4 lg:grid-cols-2">
          <section
            aria-label={ADMIN_DASHBOARD_MESSAGES.vaultFillTitle}
            className="rounded-2xl border border-dashed border-gray-300 bg-white p-5"
          >
            <h2 className="text-sm font-semibold uppercase text-gray-500">
              {ADMIN_DASHBOARD_MESSAGES.vaultFillTitle}
            </h2>
            <p className="mt-3 text-sm text-gray-600">
              {ADMIN_DASHBOARD_MESSAGES.vaultFillUnavailable}
            </p>
            {canSeeBatches && (
              <Link
                href="/admin/candidate-batches"
                className="mt-3 inline-block text-sm font-medium text-teal-700 hover:underline"
              >
                {ADMIN_CANDIDATE_BATCHES_MESSAGES.title} →
              </Link>
            )}
          </section>
          <section
            aria-label={ADMIN_DASHBOARD_MESSAGES.slaTitle}
            className="rounded-2xl border border-dashed border-gray-300 bg-white p-5"
          >
            <h2 className="text-sm font-semibold uppercase text-gray-500">
              {ADMIN_DASHBOARD_MESSAGES.slaTitle}
            </h2>
            <p className="mt-3 text-sm text-gray-600">
              {ADMIN_DASHBOARD_MESSAGES.slaUnavailable}
            </p>
            {canSeeTalepler && (
              <Link
                href="/admin/uretim-talepleri"
                className="mt-3 inline-block text-sm font-medium text-teal-700 hover:underline"
              >
                Üretim Talepleri →
              </Link>
            )}
          </section>
        </div>

        {/* Haftalık yönetici özeti: son işlemler (salt okunur, yetkiye bağlı).
            AK-17: audit.view olmayan rolde bölüm HİÇ render edilmez — kapalı
            bir özelliğin başlığı/kartı kullanıcıya gösterilmez. */}
        {canSeeAudit && (
        <section
          aria-label={ADMIN_DASHBOARD_MESSAGES.auditDigestTitle}
          className="mb-8 rounded-2xl border border-gray-200 bg-white shadow-sm"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 bg-gray-50 px-6 py-4">
            <div>
              <h2 className="font-semibold text-gray-900">
                {ADMIN_DASHBOARD_MESSAGES.auditDigestTitle}
              </h2>
              <p className="mt-0.5 text-xs text-gray-500">
                {ADMIN_DASHBOARD_MESSAGES.auditDigestHint}
              </p>
            </div>
            {canSeeAudit && (
              <Link
                href="/admin/audit"
                className="text-sm font-medium text-teal-700 hover:underline"
              >
                {ADMIN_DASHBOARD_MESSAGES.auditDigestTitle} →
              </Link>
            )}
          </div>
          <div className="px-6 py-4">
            {auditPage === null || auditPage.status === "error" ? (
              <p className="text-sm text-amber-800">
                {ADMIN_DASHBOARD_MESSAGES.metricUnavailable}
              </p>
            ) : auditPage.items.length === 0 ? (
              <p className="text-sm text-gray-600">
                {ADMIN_DASHBOARD_MESSAGES.sectionBackNote}
              </p>
            ) : (
              <ul className="divide-y divide-gray-100">
                {auditPage.items.slice(0, 5).map((entry) => (
                  <li
                    key={entry.id}
                    className="flex flex-wrap items-baseline gap-x-3 py-2 text-sm"
                  >
                    <span className="text-xs text-gray-500">
                      {entry.performedAt
                        ? entry.performedAt.slice(0, 16).replace("T", " ")
                        : "—"}
                    </span>
                    <span
                      className="font-medium text-gray-900"
                      title={entry.actionCode}
                    >
                      {auditIslemEtiketi(entry.actionCode)}
                    </span>
                    <span className="text-gray-600">
                      {entry.entityType}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
        )}

        <section
          aria-label="Bölümler"
          className="rounded-2xl border border-gray-200 bg-white shadow-sm"
        >
          <div className="border-b border-gray-200 bg-gray-50 px-6 py-4">
            <h2 className="font-semibold text-gray-900">
              {ADMIN_DASHBOARD_MESSAGES.navTitle}
            </h2>
          </div>
          <ul className="divide-y divide-gray-200">
            {visibleNavItems.map((item) => (
              <li key={item.href}>
                <Link
                  href={item.href}
                  className="flex items-center justify-between gap-4 px-6 py-4 hover:bg-gray-50"
                >
                  <span>
                    <span className="block font-semibold text-gray-900">
                      {item.title}
                    </span>
                    <span className="mt-0.5 block text-sm text-gray-600">
                      {item.description}
                    </span>
                  </span>
                  <span aria-hidden="true" className="text-gray-400">
                    →
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </main>
  )
}

/** Bilinen denetim işlem kodlarını Türkçeleştirir; bilinmeyen ham kalır. */
function auditIslemEtiketi(code: string): string {
  const labels: Record<string, string> = {
    "question.edit": "Soru düzenleme",
    "curriculum.teaching_approval": "Konu onayı kararı",
    "admin_user_role.assign": "Rol atama",
    "admin_user_role.revoke": "Rol kaldırma",
  }
  return labels[code] ?? code
}

function MetricCard({
  label,
  value,
  hint,
  breakdown,
}: {
  label: string
  value: number | null
  hint?: string
  breakdown?: Record<string, number>
}) {
  if (value === null) {
    return (
      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-5 shadow-sm">
        <h2 className="text-sm font-semibold text-gray-500 uppercase">
          {label}
        </h2>
        <p className="mt-2 text-sm text-amber-800">
          {ADMIN_DASHBOARD_MESSAGES.metricUnavailable}
        </p>
      </div>
    )
  }

  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
      <h2 className="text-sm font-semibold text-gray-500 uppercase">
        {label}
      </h2>
      <p className="mt-1 text-3xl font-bold text-gray-900">
        {value.toLocaleString("tr-TR")}
      </p>
      {breakdown && Object.keys(breakdown).length > 0 && (
        <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-gray-600">
          {Object.entries(breakdown).map(([key, count]) => (
            <div key={key} className="flex items-center gap-1">
              <dt className="text-gray-500">{key}</dt>
              <dd className="font-semibold text-gray-900">
                {count.toLocaleString("tr-TR")}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {hint && <p className="mt-2 text-xs text-gray-400">{hint}</p>}
    </div>
  )
}
