import Link from "next/link"
import { redirect } from "next/navigation"

import {
  getYarismaErrorMessage,
  hasYarismalarPermission,
  listYarismaDersleri,
  listYarismalar,
  YARISMA_STATUS_LABELS,
  YARISMA_STATUS_VALUES,
  YARISMA_MESSAGES,
  type YarismaSatiri,
} from "@/lib/admin/yarismalar"

const PAGE_SIZE = 50
const DAY_OPTIONS = [7, 14, 30, 90] as const

type SearchParams = Promise<{
  durum?: string
  ders?: string
  sinif?: string
  gun?: string
  sayfa?: string
  ok?: string
  error?: string
}>

function durumEtiket(status: string): string {
  return (
    YARISMA_STATUS_LABELS[status as keyof typeof YARISMA_STATUS_LABELS] ??
    status
  )
}

function tarih(value: string | null): string {
  if (!value) return "—"
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return "—"
  return parsed.toLocaleString("tr-TR")
}

function YarismaSatiriSatiri({ satir }: { satir: YarismaSatiri }) {
  return (
    <tr className="border-b border-gray-100">
      <td className="px-3 py-2 font-mono text-xs">{satir.code || "—"}</td>
      <td className="px-3 py-2">{satir.subjectName ?? "—"}</td>
      <td className="px-3 py-2">{satir.gradeLevel ?? "—"}</td>
      <td className="px-3 py-2">{durumEtiket(satir.status)}</td>
      <td className="px-3 py-2">{satir.playerCount}</td>
      <td className="px-3 py-2">
        {satir.currentQuestionOrder !== null
          ? `${satir.currentQuestionOrder}/${satir.questionCount ?? "?"}`
          : `${satir.questionCount ?? "—"}`}
      </td>
      <td className="px-3 py-2 text-xs">{tarih(satir.createdAt)}</td>
      <td className="px-3 py-2">
        <Link
          className="text-blue-700 underline"
          href={`/admin/yarismalar/${satir.id}`}
        >
          Detay
        </Link>
      </td>
    </tr>
  )
}

export default async function YarismalarPage({
  searchParams,
}: {
  searchParams: SearchParams
}) {
  if (!(await hasYarismalarPermission())) {
    redirect("/dashboard")
  }

  const params = await searchParams
  const durum = YARISMA_STATUS_VALUES.includes(
    params.durum as (typeof YARISMA_STATUS_VALUES)[number]
  )
    ? (params.durum as string)
    : ""
  const ders = params.ders ?? ""
  const sinifNum = params.sinif ? Number.parseInt(params.sinif, 10) : null
  const sinif =
    sinifNum !== null && sinifNum >= 1 && sinifNum <= 12 ? sinifNum : null
  const gun = DAY_OPTIONS.includes(Number(params.gun) as (typeof DAY_OPTIONS)[number])
    ? Number(params.gun)
    : 14
  const sayfa = Math.max(1, Number.parseInt(params.sayfa ?? "1", 10) || 1)
  const offset = (sayfa - 1) * PAGE_SIZE

  const liste = await listYarismalar({
    status: durum || null,
    subjectId: ders || null,
    grade: sinif,
    days: gun,
    limit: PAGE_SIZE,
    offset,
  })

  const dersler = await listYarismaDersleri()
  const toplam = liste?.total ?? 0
  const sayfaSayisi = Math.max(1, Math.ceil(toplam / PAGE_SIZE))
  const errorMessage = getYarismaErrorMessage(params.error)

  return (
    <main className="mx-auto max-w-6xl p-6">
      <header className="mb-6">
        <Link href="/admin" className="text-sm text-gray-500 hover:underline">
          {YARISMA_MESSAGES.backToAdmin}
        </Link>
        <h1 className="mt-1 text-2xl font-semibold text-gray-900">
          {YARISMA_MESSAGES.title}
        </h1>
        <p className="mt-1 text-sm text-gray-600">{YARISMA_MESSAGES.subtitle}</p>
      </header>

      {errorMessage ? (
        <div
          role="alert"
          className="mb-4 rounded border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800"
        >
          {errorMessage}
        </div>
      ) : null}

      <form method="get" className="mb-6 flex flex-wrap items-end gap-3">
        <label className="text-sm text-gray-700">
          {YARISMA_MESSAGES.statusLabel}
          <select
            name="durum"
            defaultValue={durum}
            className="mt-1 block rounded border border-gray-300 px-2 py-1"
          >
            <option value="">{YARISMA_MESSAGES.allStatuses}</option>
            {YARISMA_STATUS_VALUES.map((value) => (
              <option key={value} value={value}>
                {YARISMA_STATUS_LABELS[value]}
              </option>
            ))}
          </select>
        </label>

        <label className="text-sm text-gray-700">
          {YARISMA_MESSAGES.subjectLabel}
          <select
            name="ders"
            defaultValue={ders}
            className="mt-1 block rounded border border-gray-300 px-2 py-1"
          >
            <option value="">{YARISMA_MESSAGES.allSubjects}</option>
            {dersler.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>

        <label className="text-sm text-gray-700">
          {YARISMA_MESSAGES.gradeLabel}
          <select
            name="sinif"
            defaultValue={sinif !== null ? String(sinif) : ""}
            className="mt-1 block rounded border border-gray-300 px-2 py-1"
          >
            <option value="">{YARISMA_MESSAGES.allGrades}</option>
            {Array.from({ length: 12 }, (_, i) => i + 1).map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </label>

        <label className="text-sm text-gray-700">
          {YARISMA_MESSAGES.daysLabel} ({YARISMA_MESSAGES.daysUnit})
          <select
            name="gun"
            defaultValue={String(gun)}
            className="mt-1 block rounded border border-gray-300 px-2 py-1"
          >
            {DAY_OPTIONS.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>

        <button
          type="submit"
          className="rounded bg-gray-900 px-4 py-1.5 text-sm text-white hover:bg-gray-700"
        >
          {YARISMA_MESSAGES.filterLabel}
        </button>
      </form>

      {liste === null ? (
        <div
          role="alert"
          className="rounded border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800"
        >
          {YARISMA_MESSAGES.listError}
        </div>
      ) : liste.rows.length === 0 ? (
        <p className="rounded border border-gray-200 bg-gray-50 px-4 py-6 text-center text-sm text-gray-600">
          {YARISMA_MESSAGES.empty}
        </p>
      ) : (
        <div className="overflow-x-auto rounded border border-gray-200">
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead className="bg-gray-50 text-left text-xs uppercase text-gray-500">
              <tr>
                <th className="px-3 py-2">Kod</th>
                <th className="px-3 py-2">Ders</th>
                <th className="px-3 py-2">Sınıf</th>
                <th className="px-3 py-2">Durum</th>
                <th className="px-3 py-2">Oyuncu</th>
                <th className="px-3 py-2">Soru</th>
                <th className="px-3 py-2">Oluşturma</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {liste.rows.map((satir) => (
                <YarismaSatiriSatiri key={satir.id} satir={satir} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      <nav
        aria-label={YARISMA_MESSAGES.paginationLabel}
        className="mt-4 flex items-center gap-4 text-sm"
      >
        {sayfa > 1 ? (
          <Link
            className="rounded border border-gray-300 px-3 py-1 hover:bg-gray-100"
            href={`/admin/yarismalar?${new URLSearchParams({
              ...(durum ? { durum } : {}),
              ...(ders ? { ders } : {}),
              ...(sinif !== null ? { sinif: String(sinif) } : {}),
              gun: String(gun),
              sayfa: String(sayfa - 1),
            }).toString()}`}
          >
            {YARISMA_MESSAGES.prevPage}
          </Link>
        ) : null}
        <span className="text-gray-500">
          {sayfa} / {sayfaSayisi} ({YARISMA_MESSAGES.totalLabel} {toplam})
        </span>
        {sayfa < sayfaSayisi ? (
          <Link
            className="rounded border border-gray-300 px-3 py-1 hover:bg-gray-100"
            href={`/admin/yarismalar?${new URLSearchParams({
              ...(durum ? { durum } : {}),
              ...(ders ? { ders } : {}),
              ...(sinif !== null ? { sinif: String(sinif) } : {}),
              gun: String(gun),
              sayfa: String(sayfa + 1),
            }).toString()}`}
          >
            {YARISMA_MESSAGES.nextPage}
          </Link>
        ) : null}
      </nav>
    </main>
  )
}
