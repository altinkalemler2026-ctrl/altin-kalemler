import Link from "next/link"
import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { hasCandidateBatchReadPermission } from "@/lib/admin/candidate-batches"
import {
  BULK_GROUP_DESCRIPTIONS,
  BULK_GROUP_ORDER,
  groupBulkCandidates,
  mapBulkStatusSnapshot,
} from "@/lib/admin/bulk-gate-control"
import BulkControlPanel from "./BulkControlPanel"
import BulkDuzeltmePanel from "./BulkDuzeltmePanel"
import BulkKasaTransferPanel from "./BulkKasaTransferPanel"
import BulkReadinessPanel from "./BulkReadinessPanel"
import BulkResultList from "./BulkResultList"
import HumanReviewPanel from "./HumanReviewPanel"

type Params = Promise<{ id: string }>
type SearchParams = Promise<{
  ok?: string | string[]
  error?: string | string[]
  taskPage?: string | string[]
}>

type GenericRpc = (
  functionName: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message: string } | null }>

function firstValue(value: string | string[] | undefined): string | null {
  if (typeof value === "string") return value
  if (Array.isArray(value) && typeof value[0] === "string") return value[0]
  return null
}

/**
 * WP-10 — Aday toplu kontrol listesi.
 *
 * Tek adaylı detay sayfası (`/admin/candidate-batches/[id]`) korunur; bu
 * sayfa toplu kapsamı, ilerlemeyi ve sonuç gruplarını gösterir.
 */
export default async function CandidateBatchBulkPage({
  params,
  searchParams,
}: {
  params: Params
  searchParams: SearchParams
}) {
  const { id } = await params
  const query = await searchParams

  const supabase = await createClient()
  const { data: userData } = await supabase.auth.getUser()
  if (!userData.user) {
    redirect("/login")
  }
  if (!(await hasCandidateBatchReadPermission())) {
    redirect("/admin/candidate-batches")
  }

  const rpc = supabase.rpc.bind(supabase) as unknown as GenericRpc
  const { data, error } = await rpc("get_bulk_gate_control_status", {
    p_batch_id: id,
  })

  if (error) {
    redirect(`/admin/candidate-batches/${id}`)
  }

  const snapshot = mapBulkStatusSnapshot(data)
  const groups = groupBulkCandidates(snapshot.candidates)
  const okMessage = firstValue(query.ok)
  const errorMessage = firstValue(query.error)

  const grupSayi = (g: string) => groups[g as keyof typeof groups]?.length ?? 0
  const toplamAday = snapshot.candidates.length

  return (
    <main className="mx-auto w-full max-w-6xl space-y-6 px-4 py-6">
      <header className="space-y-3">
        <nav className="flex flex-wrap items-center gap-2 text-sm text-slate-500" aria-label="Gezinme yolu">
          <Link href="/admin/candidate-batches" className="hover:text-slate-900">
            Üretilen Adaylar
          </Link>
          <span>/</span>
          <Link href={`/admin/candidate-batches/${id}`} className="hover:text-slate-900">
            Aday paketi
          </Link>
          <span>/</span>
          <span className="font-medium text-slate-900">Adaylar</span>
        </nav>
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold text-indigo-700">
                <span className="h-1.5 w-1.5 rounded-full bg-indigo-600" />
                Aday Havuzu &amp; Aktarım Kontrolü
              </span>
              <span className="inline-flex items-center rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-xs font-medium text-slate-600">
                Toplu kontrol — model çağrısı yapmaz
              </span>
            </div>
            <h1 className="text-3xl font-semibold tracking-tight text-slate-900 sm:text-4xl">
              Üretilen Adaylar
            </h1>
            <p className="max-w-2xl text-sm leading-relaxed text-slate-600">
              Yapay zekâ ve harici kaynaklardan aktarılan adayları inceleyin ve
              toplu denetime gönderin. Toplu kontrol yalnızca kapı kontrol kayıtlarını
              açar; başarı veya insan onayı değildir.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/admin/candidate-batches/${id}`}
              className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
            >
              Aday paketi detayına dön
            </Link>
            <Link
              href={`/admin/candidate-batches/${id}/islem-durumu`}
              className="inline-flex min-h-[44px] items-center rounded-lg border border-indigo-200 bg-indigo-50 px-4 py-2 text-sm font-medium text-indigo-700 hover:bg-indigo-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
            >
              Denetimdekileri Görüntüle
            </Link>
          </div>
        </div>
      </header>

      {/* Stitch özet kartları — gerçek grup sayılarıyla (örnek veri taşınmadı) */}
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Özet">
        {[
          { baslik: 'Toplam Aday', deger: toplamAday, aciklama: 'Paketteki bütün adaylar' },
          { baslik: 'Kontrol Bekleyen', deger: grupSayi('waiting'), aciklama: 'Otomatikleştirilebilir kapı kontrolü eksik', renk: 'primary' },
          { baslik: 'İnsan Bekleyen', deger: grupSayi('human_pending'), aciklama: 'Gerçek insan ölçümü/dış kanıt gerekir', renk: 'error' },
          { baslik: 'Nihai Onay Bekleyen', deger: grupSayi('ready_for_approval'), aciklama: 'Zorunlu koşullar tamam; insan kararı ayrı' },
        ].map((k) => (
          <div key={k.baslik} className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">{k.baslik}</div>
            <div className={`mt-2 text-3xl font-bold tracking-tight ${k.renk === 'primary' ? 'text-indigo-600' : k.renk === 'error' ? 'text-rose-700' : 'text-slate-900'}`}>
              {k.deger.toLocaleString('tr-TR')}
            </div>
            <p className="mt-1 text-xs text-slate-500">{k.aciklama}</p>
          </div>
        ))}
      </section>

      {okMessage && (
        <p
          role="status"
          className="rounded-md border border-green-300 bg-green-50 px-4 py-3 text-sm text-green-900"
        >
          {okMessage}
        </p>
      )}
      {errorMessage && (
        <p
          role="alert"
          className="rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900"
        >
          {errorMessage}
        </p>
      )}

      <BulkControlPanel
        batchId={id}
        runs={snapshot.runs}
        taskCounts={snapshot.taskCounts}
        candidates={snapshot.candidates}
      />

      {/* AK-BULK-READINESS-02 — toplu hazırlık değerlendirmesi (kanonik
          038 motoru, aday bazlı gerekçeli sonuç; onay/kasa yapmaz) */}
      <BulkReadinessPanel
        batchId={id}
        candidateIds={snapshot.candidates.map((c) => c.stagingQuestionId)}
        labels={Object.fromEntries(
          snapshot.candidates.map((c) => [
            c.stagingQuestionId,
            c.clientQuestionId ?? `Aday ${c.candidatePosition}`,
          ])
        )}
      />

      {/* AK-BULK-REVIEW-01 — paket bazlı insan inceleme görevleri
          (atama/takip; değerlendirme formları aday detayında kalır,
          bağımsızlık ve kimlik kuralları 168 RPC'sinde fail-closed) */}
      <HumanReviewPanel
        batchId={id}
        candidates={snapshot.candidates}
        taskPage={Math.max(1, Number(firstValue(query.taskPage) ?? "1") || 1)}
      />

      {/* AK-BULK-KASA-01 — seçili adayları kendi hedef haftalık kasalarına
          toplu aktarım (178 hedef çözücü + 171 yerleşim kapıları; Önizle →
          tek tıklama; belirsiz aday gerekçesiyle bekler, mükerrer
          yerleşim sıfır artış döner) */}
      <BulkKasaTransferPanel
        batchId={id}
        candidates={snapshot.candidates}
      />

      {/* AK-BULK-DUZELTME-01 — denetimde geçmeyen adayları mevcut 173
          düzeltme kuyruğuna toplu gönderme (aday başına TEK açık istek;
          tekrar gönderim mevcut göreve döner) */}
      <BulkDuzeltmePanel
        batchId={id}
        candidates={snapshot.candidates}
      />

      <section className="space-y-4">
        <h2 className="text-base font-semibold text-slate-900">Sonuç listesi</h2>
        <p className="text-sm text-gray-700">
          Altı grupta adaylar gösterilir. &quot;Hatasız&quot; garantisi verilmez;
          her satırda kapı özeti ve engel nedeni vardır. Soru/çözüm/kanıtlar
          sayfadan ayrılmadan açılır.
        </p>
        {BULK_GROUP_ORDER.map((group) => (
          <BulkResultList
            key={group}
            group={group}
            label={BULK_GROUP_DESCRIPTIONS[group]}
            rows={groups[group]}
            batchId={id}
          />
        ))}
      </section>
    </main>
  )
}
