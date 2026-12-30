import Link from "next/link"
import { redirect } from "next/navigation"

import {
  getYarismaDetay,
  getYarismaErrorMessage,
  hasYarismaManagePermission,
  hasYarismalarPermission,
  YARISMA_MESSAGES,
  YARISMA_PLAYER_STATUS_LABELS,
  YARISMA_STATUS_LABELS,
  type YarismaDetay,
} from "@/lib/admin/yarismalar"

import ConfirmSubmit from "@/components/admin/ConfirmSubmit"
import { iptalYarismaAction } from "../actions"

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type SearchParams = Promise<{ ok?: string; error?: string }>

function durumEtiket(status: string): string {
  return (
    YARISMA_STATUS_LABELS[status as keyof typeof YARISMA_STATUS_LABELS] ??
    status
  )
}

function oyuncuEtiket(status: string): string {
  return YARISMA_PLAYER_STATUS_LABELS[status] ?? status
}

function tarih(value: string | null): string {
  if (!value) return "—"
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return "—"
  return parsed.toLocaleString("tr-TR")
}

function kisalt(id: string): string {
  return id.slice(0, 8)
}

function Bilgi({ etiket, deger }: { etiket: string; deger: string }) {
  return (
    <div>
      <dt className="text-xs uppercase text-gray-500">{etiket}</dt>
      <dd className="text-sm text-gray-900">{deger}</dd>
    </div>
  )
}

function IptalFormu({ detay }: { detay: YarismaDetay }) {
  return (
    <section className="mt-8 rounded border border-red-200 bg-red-50 p-4">
      <h2 className="text-base font-semibold text-red-800">
        {YARISMA_MESSAGES.cancelHeading}
      </h2>
      <p className="mt-1 text-sm text-red-700">{YARISMA_MESSAGES.cancelHint}</p>
      <form action={iptalYarismaAction} className="mt-3 space-y-3">
        <input type="hidden" name="competition_id" value={detay.id} />
        <label className="block text-sm text-gray-700">
          {YARISMA_MESSAGES.cancelReasonLabel}
          <textarea
            name="reason"
            rows={2}
            maxLength={500}
            className="mt-1 w-full rounded border border-gray-300 px-2 py-1"
          />
        </label>
        {/* AK-17: iptal geri alınamaz — tek tıkla gönderilmez, onay adımı ister. */}
        <ConfirmSubmit
          label={YARISMA_MESSAGES.cancelConfirmLabel}
          confirmLabel="Evet, iptal et"
          danger
          className="rounded bg-red-700 px-4 py-1.5 text-sm text-white hover:bg-red-600"
        />
      </form>
    </section>
  )
}

export default async function YarismaDetayPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: SearchParams
}) {
  if (!(await hasYarismalarPermission())) {
    redirect("/dashboard")
  }

  const { id } = await params
  const query = await searchParams
  const backLink = (
    <Link
      href="/admin/yarismalar"
      className="text-sm text-gray-500 hover:underline"
    >
      {YARISMA_MESSAGES.backToAdmin}
    </Link>
  )

  if (!UUID_PATTERN.test(id)) {
    return (
      <main className="mx-auto max-w-4xl p-6">
        {backLink}
        <p className="mt-4 text-sm text-red-700">
          {YARISMA_MESSAGES.notFound}
        </p>
      </main>
    )
  }

  const detay = await getYarismaDetay(id)

  if (!detay) {
    return (
      <main className="mx-auto max-w-4xl p-6">
        {backLink}
        <p className="mt-4 text-sm text-red-700">
          {YARISMA_MESSAGES.detailError}
        </p>
      </main>
    )
  }

  const errorMessage = getYarismaErrorMessage(query.error)
  const showCancel =
    detay.canCancel && (await hasYarismaManagePermission())

  return (
    <main className="mx-auto max-w-5xl p-6">
      {backLink}

      {query.ok === "iptal" ? (
        <div
          role="status"
          className="mt-3 rounded border border-green-200 bg-green-50 px-4 py-2 text-sm text-green-800"
        >
          {YARISMA_MESSAGES.cancelSuccess}
        </div>
      ) : null}
      {errorMessage ? (
        <div
          role="alert"
          className="mt-3 rounded border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800"
        >
          {errorMessage}
        </div>
      ) : null}

      <header className="mt-3">
        <h1 className="text-2xl font-semibold text-gray-900">
          {detay.code || detay.id}
        </h1>
        <p className="mt-1 text-sm text-gray-600">
          {durumEtiket(detay.status)}
          {detay.status === "active" && detay.currentQuestionOrder !== null
            ? ` — soru ${detay.currentQuestionOrder}/${detay.questionCount ?? "?"}`
            : ""}
        </p>
      </header>

      <dl className="mt-5 grid grid-cols-2 gap-4 rounded border border-gray-200 p-4 sm:grid-cols-3">
        <Bilgi etiket="Ders" deger={detay.subjectName ?? "—"} />
        <Bilgi etiket="Sınıf" deger={String(detay.gradeLevel ?? "—")} />
        <Bilgi etiket="Tür" deger={detay.type || "—"} />
        <Bilgi
          etiket="Soru sayısı"
          deger={String(detay.questionCount ?? "—")}
        />
        <Bilgi etiket="Kazanan" deger={detay.winnerUserId ? kisalt(detay.winnerUserId) : "—"} />
        <Bilgi etiket="Başlama" deger={tarih(detay.serverStartedAt)} />
        <Bilgi etiket="Bitiş" deger={tarih(detay.serverCompletedAt)} />
        <Bilgi etiket="Oluşturma" deger={tarih(detay.createdAt)} />
      </dl>

      <section className="mt-8">
        <h2 className="text-base font-semibold text-gray-900">
          {YARISMA_MESSAGES.playersTitle}
        </h2>
        {detay.players.length === 0 ? (
          <p className="mt-2 text-sm text-gray-600">{YARISMA_MESSAGES.none}</p>
        ) : (
          <div className="mt-2 overflow-x-auto rounded border border-gray-200">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50 text-left text-xs uppercase text-gray-500">
                <tr>
                  <th className="px-3 py-2">Slot</th>
                  <th className="px-3 py-2">Oyuncu</th>
                  <th className="px-3 py-2">Durum</th>
                  <th className="px-3 py-2">Puan</th>
                  <th className="px-3 py-2">D/Y/P/S</th>
                  <th className="px-3 py-2">Bitiş</th>
                </tr>
              </thead>
              <tbody>
                {detay.players.map((oyuncu) => (
                  <tr key={oyuncu.userId} className="border-b border-gray-100">
                    <td className="px-3 py-2">{oyuncu.playerSlot ?? "—"}</td>
                    <td className="px-3 py-2 font-mono text-xs">
                      {kisalt(oyuncu.userId)}
                    </td>
                    <td className="px-3 py-2">{oyuncuEtiket(oyuncu.status)}</td>
                    <td className="px-3 py-2">{oyuncu.totalPoints}</td>
                    <td className="px-3 py-2 text-xs">
                      {oyuncu.correctCount}/{oyuncu.wrongCount}/
                      {oyuncu.passCount}/{oyuncu.timeoutCount}
                    </td>
                    <td className="px-3 py-2 text-xs">{tarih(oyuncu.finishedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="mt-8">
        <h2 className="text-base font-semibold text-gray-900">
          {YARISMA_MESSAGES.questionsTitle}
        </h2>
        {detay.questions.length === 0 ? (
          <p className="mt-2 text-sm text-gray-600">{YARISMA_MESSAGES.none}</p>
        ) : (
          <div className="mt-2 overflow-x-auto rounded border border-gray-200">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50 text-left text-xs uppercase text-gray-500">
                <tr>
                  <th className="px-3 py-2">Sıra</th>
                  <th className="px-3 py-2">Soru</th>
                  <th className="px-3 py-2">Zorluk</th>
                  <th className="px-3 py-2">Gönderim</th>
                  <th className="px-3 py-2">Son yanıt</th>
                  <th className="px-3 py-2">Yanıtlayan</th>
                </tr>
              </thead>
              <tbody>
                {detay.questions.map((soru) => (
                  <tr key={soru.id} className="border-b border-gray-100">
                    <td className="px-3 py-2">{soru.order ?? "—"}</td>
                    <td className="px-3 py-2 font-mono text-xs">
                      {kisalt(soru.questionId)}
                    </td>
                    <td className="px-3 py-2">{soru.difficulty ?? "—"}</td>
                    <td className="px-3 py-2 text-xs">{tarih(soru.sentAt)}</td>
                    <td className="px-3 py-2 text-xs">
                      {tarih(soru.deadlineAt)}
                    </td>
                    <td className="px-3 py-2">{soru.answerCount}/2</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {detay.disconnectCount > 0 ? (
          <p className="mt-2 text-xs text-gray-500">
            {YARISMA_MESSAGES.disconnectsTitle}: {detay.disconnectCount}
          </p>
        ) : null}
      </section>

      {showCancel ? <IptalFormu detay={detay} /> : null}
    </main>
  )
}
