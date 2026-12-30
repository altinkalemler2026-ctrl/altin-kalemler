import Link from "next/link"
import { redirect } from "next/navigation"

import {
  getOperasyonSagligi,
  guvenliOperasyonSagligi,
  hasOperasyonPermission,
  OPERASYON_MESSAGES as OM,
  sureMetni,
} from "@/lib/admin/operasyon"
import {
  AUDIT_PAGE_SIZE,
  hasAuditViewPermission,
  listAuditLog,
} from "@/lib/admin/audit-log"

/**
 * AK-17 — Operasyon Komuta Merkezi.
 *
 * Veri kaynağı değişmedi: `admin_operasyon_sagligi()` tek çekim JSON +
 * (audit.view varsa) denetim kaydı beslemesi. Değişen sunum sırası:
 * önce İSTİSNALAR (varsa), sonra KPI, kuyruk yaşları, dağılım, hatalar,
 * açık işler, çalışan kalpleri, kasa durumu ve olay akışı.
 *
 * Üretim kuralı: geçmişi olmayan metrik için sahte sparkline çizilmez;
 * yaş barları yalnız gerçek `en_eski_bekleyen_sn` değerleridir. Kasa
 * doluluğunu toplayan sunucu ucu olmadığı için o bölüm dürüst boş durum
 * olarak basılır (backend kararı bekliyor).
 */

// Eşik: 2 saat (kuyruk yaşı kırmızıya bu eşikte döner; UI politikasıdır,
// sayısal bir KPI değildir).
const YAS_ESIGI_SN = 2 * 3600

const KUYRUK_ETIKETI: Record<string, string> = {
  ai_job: "AI işleri",
  gate: "Kapı görevleri",
  gate_gorev: "Kapı görevleri",
  denetim: "Denetim kalemleri",
  dagitim: "Dağıtım",
  recalc: "Yeniden hesaplama",
}

const DURUM_ETIKETI: Record<string, string> = {
  calisiyor: OM.durumCalisiyor,
  running: OM.durumCalisiyor,
  durdu: OM.durumDurdu,
  paused: "Duraklatıldı",
  stopped: OM.durumDurdu,
  degraded: "Sorunlu çalışıyor",
}

function kuyrukEtiketi(kuyruk: string): string {
  return KUYRUK_ETIKETI[kuyruk] ?? kuyruk
}

function durumEtiketi(durum: string): string {
  return DURUM_ETIKETI[durum?.trim().toLowerCase()] ?? durum ?? OM.durumBilinmiyor
}

function toplam(sayilar: Record<string, number>): number {
  return Object.values(sayilar).reduce((a, b) => a + b, 0)
}

function SayacKart({
  etiket,
  deger,
  alt,
  alarm,
}: {
  etiket: string
  deger: string | number
  alt?: string
  alarm?: boolean
}) {
  return (
    <div
      className={`rounded-xl border bg-white p-4 ${
        alarm ? "border-red-300 bg-red-50" : "border-gray-200"
      }`}
    >
      <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">
        {etiket}
      </div>
      <div className="mt-1 text-2xl font-semibold tabular-nums text-gray-900">
        {deger}
      </div>
      {alt ? <div className="mt-1 text-xs text-gray-500">{alt}</div> : null}
    </div>
  )
}

/** Dağılım barı: gerçek durum sayaçları; bilinmeyen durum ham etiketle. */
function Dagitim({ sayilar }: { sayilar: Record<string, number> }) {
  const girdiler = Object.entries(sayilar).sort((a, b) => b[1] - a[1])
  const max = Math.max(1, ...girdiler.map(([, n]) => n))
  if (girdiler.length === 0) {
    return <p className="text-sm text-gray-500">{OM.empty}</p>
  }
  return (
    <ul className="space-y-2">
      {girdiler.map(([durum, adet]) => (
        <li key={durum} className="grid grid-cols-[7rem_1fr_3rem] items-center gap-2 text-sm">
          <span className="truncate" title={`${OM.teknikBilgi}: ${durum}`}>
            {durumEtiketi(durum)}
          </span>
          <span
            aria-hidden="true"
            className="h-2 overflow-hidden rounded-full bg-gray-100"
          >
            <span
              className="block h-full rounded-full bg-teal-600"
              style={{ width: `${Math.round((adet / max) * 100)}%` }}
            />
          </span>
          <span className="text-right font-bold tabular-nums">{adet}</span>
        </li>
      ))}
    </ul>
  )
}

function YasBar({ etiket, sn }: { etiket: string; sn: number | null }) {
  if (sn === null) {
    return (
      <p className="text-sm text-gray-500">
        {etiket}: {OM.empty}
      </p>
    )
  }
  const oran = Math.min(100, Math.round((sn / (24 * 3600)) * 100))
  const tone = sn >= YAS_ESIGI_SN ? "bg-red-500" : sn >= 3600 ? "bg-amber-500" : "bg-teal-600"
  return (
    <div className="grid grid-cols-[7rem_1fr_5rem] items-center gap-2 text-sm">
      <span className="truncate">{etiket}</span>
      <span aria-hidden="true" className="h-3 overflow-hidden rounded-full bg-gray-100">
        <span className={`block h-full rounded-full ${tone}`} style={{ width: `${Math.max(2, oran)}%` }} />
      </span>
      <span className="text-right font-bold tabular-nums">
        {sureMetni(sn)}
        {sn >= YAS_ESIGI_SN && (
          <span className="ml-1 text-xs font-medium text-red-700">
            ! {OM.ageEsikLabel} {sureMetni(YAS_ESIGI_SN)}
          </span>
        )}
      </span>
    </div>
  )
}

function HataOrnekleri({
  ornekler,
}: {
  ornekler: Array<Record<string, string | null>>
}) {
  if (ornekler.length === 0) return null
  return (
    <ul className="mt-2 space-y-1 text-xs text-gray-600">
      {ornekler.map((ornek, i) => (
        <li key={i} className="truncate">
          {[
            ornek.tur ? durumEtiketi(ornek.tur) : null,
            ornek.gate_key,
            ornek.error_code,
            ornek.aday_kodu,
            ornek.error_message ?? ornek.detay,
          ]
            .filter(Boolean)
            .join(" — ") || "—"}
        </li>
      ))}
    </ul>
  )
}

function IstisnaSatiri({
  ton,
  baslik,
  detay,
}: {
  ton: "err" | "warn"
  baslik: string
  detay: string
}) {
  return (
    <div
      role="alert"
      className={`rounded-xl border px-4 py-3 text-sm ${
        ton === "err"
          ? "border-red-200 bg-red-50 text-red-900"
          : "border-amber-200 bg-amber-50 text-amber-900"
      }`}
    >
      <p className="font-semibold">{baslik}</p>
      <p className="mt-0.5">{detay}</p>
    </div>
  )
}

export default async function OperasyonKomutaPage() {
  if (!(await hasOperasyonPermission())) {
    redirect("/dashboard")
  }

  // AK-17: RPC istisnası sayfayı çökertmez → null'a iner ve hata ekranı
  // basılır. Eksik alanlı tip dışı nesneler guvenliOperasyonSagligi ile
  // güvenli varsayılanlara tamamlanır.
  const saglik = guvenliOperasyonSagligi(
    await getOperasyonSagligi().catch(() => null),
  )

  // Denetim beslemesi yalnız audit.view varsa çekilir (fail-closed; denetçi
  // rolü komuta merkezinde yalnız olay akışını görür).
  const canAudit = saglik === null ? false : await hasAuditViewPermission()
  const auditPage = canAudit
    ? await listAuditLog({}, 1).catch(() => null)
    : null

  if (saglik === null) {
    return (
      <main className="mx-auto max-w-6xl p-6">
        <h1 className="mb-4 text-2xl font-semibold text-gray-900">{OM.title}</h1>
        <div
          role="alert"
          className="rounded border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800"
        >
          {OM.loadError}
        </div>
      </main>
    )
  }

  // ---- İstisna şeridi (yalnız gerçek veriden türetilir) ----
  const duranKuyruklar = saglik.kuyruklar.filter(
    (k) => k.durum.trim().toLowerCase() !== "calisiyor",
  )
  // Tip predicate'i YOK: OM.* değerleri `as const` literal tipleri olduğu
  // için predicate dizi tipine atanamıyordu (TS2677). Açık tipli dizi +
  // düz filter: yalnız sn değeri null olmayan VE eşiği aşan kayıtlar.
  const yasGirdileri: Array<{ etiket: string; sn: number | null }> = [
    { etiket: OM.aiJobsLabel, sn: saglik.yas?.ai_job ?? null },
    { etiket: OM.gateGorevLabel, sn: saglik.yas?.gate_gorev ?? null },
    { etiket: OM.denetimKalemLabel, sn: saglik.yas?.denetim_kalem ?? null },
  ]
  const esikAsanYaslar = yasGirdileri.filter(
    (y) => y.sn !== null && y.sn >= YAS_ESIGI_SN,
  )
  const bayatlar = saglik.calisanlar.filter((c) => !c.canli)
  const hatalarToplam =
    saglik.hatalar.ai_job_hata +
    saglik.hatalar.gate_gorev_hata +
    saglik.hatalar.denetim_kalem_hata +
    saglik.hatalar.dagitim_hata

  const istisnaYok =
    duranKuyruklar.length === 0 &&
    esikAsanYaslar.length === 0 &&
    bayatlar.length === 0 &&
    hatalarToplam === 0

  return (
    <main className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6">
      <header>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold text-gray-900">{OM.title}</h1>
            <p className="mt-1 text-sm text-gray-600">{OM.subtitle}</p>
          </div>
          <div className="flex flex-wrap gap-2 text-sm">
            <Link href="/admin" className="text-gray-500 hover:underline">
              {OM.backToAdmin}
            </Link>
            <Link
              href="/admin/candidate-batches"
              className="font-medium text-teal-700 hover:underline"
            >
              {OM.oneriKuyruk}
            </Link>
            <Link
              href="/admin/uretim-talepleri"
              className="font-medium text-teal-700 hover:underline"
            >
              {OM.oneriTalepler}
            </Link>
          </div>
        </div>
        {saglik.uretilme_at ? (
          <p className="mt-1 text-xs text-gray-400">
            {OM.uretilmeLabel}: {saglik.uretilme_at}
          </p>
        ) : null}
      </header>

      {/* 1) İSTİSNALAR */}
      <section aria-label="Aktif istisnalar" className="space-y-2">
        {istisnaYok ? (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
            ✓ {OM.ribbonClear}
          </div>
        ) : (
          <>
            {duranKuyruklar.map((k) => (
              <IstisnaSatiri
                key={k.kuyruk}
                ton="err"
                baslik={`${OM.ribbonStalledTitle}: ${kuyrukEtiketi(k.kuyruk)}`}
                detay={`${OM.gerekceLabel}: ${k.gerekce ?? "—"} · ${OM.guncellendiLabel}: ${k.guncellendi_at ?? "—"}`}
              />
            ))}
            {esikAsanYaslar.map((y) => (
              <IstisnaSatiri
                key={y.etiket}
                ton="err"
                baslik={`${OM.ribbonStaleAgeTitle}: ${y.etiket}`}
                detay={`${sureMetni(y.sn)} bekliyor · ${OM.ageEsikLabel} ${sureMetni(YAS_ESIGI_SN)}`}
              />
            ))}
            {bayatlar.map((c) => (
              <IstisnaSatiri
                key={c.worker_id}
                ton="warn"
                baslik={`${OM.ribbonDeadWorkerTitle}: ${c.worker_id}`}
                detay={`${OM.guncellendiLabel}: ${c.guncellendi_at ?? "—"} · ${durumEtiketi(c.durum)}`}
              />
            ))}
            {hatalarToplam > 0 && (
              <IstisnaSatiri
                ton="warn"
                baslik={`${OM.ribbonErrorTitle} (${hatalarToplam})`}
                detay={OM.orneklerTitle}
              />
            )}
          </>
        )}
      </section>

      {/* 2) KPI kartları — gerçek toplamalar */}
      <section
        aria-label="Kuyruk genişliği"
        className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6"
      >
        <SayacKart etiket={OM.aiJobsLabel} deger={toplam(saglik.geninlik.ai_jobs)} />
        <SayacKart etiket={OM.gateGorevLabel} deger={toplam(saglik.geninlik.gate_gorevleri)} />
        <SayacKart etiket={OM.gateKosLabel} deger={saglik.geninlik.gate_koslari_acik} />
        <SayacKart etiket={OM.recalcLabel} deger={saglik.geninlik.recalc_bekleyen} />
        <SayacKart etiket={OM.dagitimLabel} deger={saglik.geninlik.dagitim_aktif} />
        <SayacKart
          etiket={OM.hatalarTitle}
          deger={hatalarToplam}
          alarm={hatalarToplam > 0}
        />
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* 3) Kuyruk yaşları */}
        <section className="rounded-xl border border-gray-200 bg-white p-4">
          <h2 className="mb-3 text-base font-semibold text-gray-900">
            {OM.yasTitleKuyruk}
          </h2>
          <div className="space-y-3">
            <YasBar etiket={OM.aiJobsLabel} sn={saglik.yas.ai_job} />
            <YasBar etiket={OM.gateGorevLabel} sn={saglik.yas.gate_gorev} />
            <YasBar etiket={OM.denetimKalemLabel} sn={saglik.yas.denetim_kalem} />
          </div>
        </section>

        {/* 4) Kuyruk genişliği dağılımı */}
        <section className="rounded-xl border border-gray-200 bg-white p-4">
          <h2 className="mb-3 text-base font-semibold text-gray-900">
            {OM.geninlikDagilim}
          </h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <h3 className="mb-2 text-xs font-semibold uppercase text-gray-500">
                {OM.aiJobsLabel}
              </h3>
              <Dagitim sayilar={saglik.geninlik.ai_jobs} />
            </div>
            <div>
              <h3 className="mb-2 text-xs font-semibold uppercase text-gray-500">
                {OM.gateGorevLabel}
              </h3>
              <Dagitim sayilar={saglik.geninlik.gate_gorevleri} />
            </div>
            <div className="sm:col-span-2">
              <h3 className="mb-2 text-xs font-semibold uppercase text-gray-500">
                {OM.denetimKalemLabel}
              </h3>
              <Dagitim sayilar={saglik.geninlik.denetim_kalemleri} />
            </div>
          </div>
        </section>
      </div>

      {/* 5) Denetim kuyrukları */}
      <section className="rounded-xl border border-gray-200 bg-white">
        <header className="border-b border-gray-100 px-4 py-3">
          <h2 className="text-base font-semibold text-gray-900">{OM.kuyruklarTitle}</h2>
        </header>
        {saglik.kuyruklar.length === 0 ? (
          <p className="px-4 py-6 text-sm text-gray-500">{OM.empty}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50 text-left text-xs uppercase text-gray-500">
                <tr>
                  <th className="px-3 py-2">{OM.kuyrukLabel}</th>
                  <th className="px-3 py-2">{OM.durumLabel}</th>
                  <th className="px-3 py-2">{OM.gerekceLabel}</th>
                  <th className="px-3 py-2">{OM.guncellendiLabel}</th>
                </tr>
              </thead>
              <tbody>
                {saglik.kuyruklar.map((k) => {
                  const duruyor = k.durum.trim().toLowerCase() === "calisiyor"
                  return (
                    <tr key={k.kuyruk} className="border-b border-gray-100">
                      <td className="px-3 py-2 font-medium">
                        {kuyrukEtiketi(k.kuyruk)}
                        <span className="sr-only">{` (${k.kuyruk})`}</span>
                      </td>
                      <td className="px-3 py-2">
                        <span
                          title={`${OM.teknikBilgi}: ${k.durum}`}
                          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-0.5 text-xs font-medium ${
                            duruyor
                              ? "bg-green-100 text-green-800"
                              : "bg-red-100 text-red-800"
                          }`}
                        >
                          {durumEtiketi(k.durum)}
                        </span>
                      </td>
                      <td className="max-w-md truncate px-3 py-2 text-gray-600">
                        {k.gerekce ?? "—"}
                      </td>
                      <td className="px-3 py-2 text-xs text-gray-500">
                        {k.guncellendi_at ?? "—"}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 6) Açık işler — ilerleme çubuklu */}
      <section className="rounded-xl border border-gray-200 bg-white">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 px-4 py-3">
          <h2 className="text-base font-semibold text-gray-900">{OM.aktifIslerTitle}</h2>
          <Link
            href="/admin/candidate-batches"
            className="text-sm font-medium text-teal-700 hover:underline"
          >
            {OM.oneriKuyruk}
          </Link>
        </header>
        {saglik.aktif_isler.length === 0 ? (
          <p className="px-4 py-6 text-sm text-gray-500">{OM.empty}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50 text-left text-xs uppercase text-gray-500">
                <tr>
                  <th className="px-3 py-2">{OM.turLabel}</th>
                  <th className="px-3 py-2">{OM.grupLabel}</th>
                  <th className="px-3 py-2">{OM.kuyrukLabel}</th>
                  <th className="px-3 py-2">{OM.durumLabel}</th>
                  <th className="px-3 py-2">
                    {OM.islenenLabel}/{OM.toplamLabel}
                  </th>
                  <th className="px-3 py-2">{OM.atlananLabel}</th>
                  <th className="px-3 py-2">{OM.hataLabel}</th>
                </tr>
              </thead>
              <tbody>
                {saglik.aktif_isler.map((is) => {
                  const oran =
                    is.toplam > 0
                      ? Math.min(100, Math.round((is.islenen / is.toplam) * 100))
                      : 0
                  return (
                    <tr key={is.id} className="border-b border-gray-100 align-top">
                      <td className="px-3 py-2">{is.tur}</td>
                      <td className="px-3 py-2 max-w-[14rem] truncate" title={is.grup}>
                        {is.grup}
                      </td>
                      <td className="px-3 py-2">{kuyrukEtiketi(is.kuyruk)}</td>
                      <td className="px-3 py-2">
                        <span title={`${OM.teknikBilgi}: ${is.durum}`}>
                          {durumEtiketi(is.durum)}
                        </span>
                      </td>
                      <td className="px-3 py-2 min-w-[8rem]">
                        <div className="flex items-center gap-2">
                          <span
                            aria-hidden="true"
                            className="h-2 w-20 overflow-hidden rounded-full bg-gray-100"
                          >
                            <span
                              className={`block h-full rounded-full ${
                                is.hata > 0 ? "bg-amber-500" : "bg-teal-600"
                              }`}
                              style={{ width: `${oran}%` }}
                            />
                          </span>
                          <span className="tabular-nums">
                            {is.islenen}/{is.toplam}
                          </span>
                        </div>
                      </td>
                      <td className="px-3 py-2 tabular-nums">{is.atlanan}</td>
                      <td
                        className={`px-3 py-2 tabular-nums ${
                          is.hata > 0 ? "font-semibold text-red-700" : ""
                        }`}
                      >
                        {is.hata}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 7) Hatalar + örnekler */}
      <section className="rounded-xl border border-gray-200 bg-white p-4">
        <h2 className="mb-3 text-base font-semibold text-gray-900">{OM.hatalarTitle}</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <SayacKart
            etiket={OM.aiJobHataLabel}
            deger={saglik.hatalar.ai_job_hata}
            alarm={saglik.hatalar.ai_job_hata > 0}
          />
          <SayacKart
            etiket={OM.gateGorevHataLabel}
            deger={saglik.hatalar.gate_gorev_hata}
            alarm={saglik.hatalar.gate_gorev_hata > 0}
          />
          <SayacKart
            etiket={OM.denetimKalemHataLabel}
            deger={saglik.hatalar.denetim_kalem_hata}
            alarm={saglik.hatalar.denetim_kalem_hata > 0}
          />
          <SayacKart
            etiket={OM.dagitimHataLabel}
            deger={saglik.hatalar.dagitim_hata}
            alarm={saglik.hatalar.dagitim_hata > 0}
          />
        </div>
        <HataOrnekleri
          ornekler={[
            ...saglik.hatalar.gate_gorev_ornekleri,
            ...saglik.hatalar.denetim_kalem_ornekleri,
          ]}
        />
      </section>

      {/* 8) Çalışan kalpleri — ham sayaçlar, kurgulanmış geçmiş yok */}
      <section className="rounded-xl border border-gray-200 bg-white p-4">
        <h2 className="mb-3 text-base font-semibold text-gray-900">{OM.calisanlarTitle}</h2>
        {saglik.calisanlar.length === 0 ? (
          <p className="text-sm text-gray-500">{OM.empty}</p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {saglik.calisanlar.map((c) => (
              <li
                key={c.worker_id}
                className={`rounded-xl border p-3 text-sm ${
                  c.canli ? "border-gray-200 bg-white" : "border-red-200 bg-red-50"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-semibold break-all">
                    {c.worker_id}
                  </span>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                      c.canli ? "bg-green-100 text-green-800" : "bg-red-100 text-red-800"
                    }`}
                    title={c.son_mesaj ?? undefined}
                  >
                    {c.canli ? OM.canliLabel : OM.oluLabel}
                  </span>
                </div>
                <p className="mt-1 text-xs text-gray-600">
                  {kuyrukEtiketi(c.kuyruk ?? "")}
                  {c.model ? ` · ${c.model}` : ""} ·{" "}
                  <span title={`${OM.teknikBilgi}: ${c.durum}`}>{durumEtiketi(c.durum)}</span>
                </p>
                <p className="mt-1 text-xs text-gray-500">
                  {OM.workerIslenen}: {c.islenen} · {OM.workerKalbi}: {c.guncellendi_at ?? "—"}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* 9) Kasa doluluk — dürüst boş durum (backend kararı bekliyor) */}
        <section className="rounded-xl border border-dashed border-gray-300 bg-white p-4">
          <h2 className="text-base font-semibold text-gray-900">{OM.kasaTitle}</h2>
          <p className="mt-2 text-sm text-gray-600">{OM.kasaEmpty}</p>
          <Link
            href="/admin/candidate-batches"
            className="mt-2 inline-block text-sm font-medium text-teal-700 hover:underline"
          >
            {OM.oneriKuyruk}
          </Link>
        </section>

        {/* 10) Olay akışı — denetim kaydı (audit.view varsa) */}
        <section className="rounded-xl border border-gray-200 bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-gray-900">
              {OM.olayAkisiTitle}
            </h2>
            {canAudit && (
              <Link
                href="/admin/audit"
                className="text-sm font-medium text-teal-700 hover:underline"
              >
                {OM.olayAkisiTumu}
              </Link>
            )}
          </div>
          {!canAudit ? (
            <p className="mt-2 text-sm text-gray-600">{OM.olayAkisiGizli}</p>
          ) : auditPage === null || auditPage.status === "error" ? (
            <p className="mt-2 text-sm text-amber-800">{OM.loadError}</p>
          ) : auditPage.items.length === 0 ? (
            <p className="mt-2 text-sm text-gray-600">{OM.olayAkisiBos}</p>
          ) : (
            <ul className="mt-2 divide-y divide-gray-100">
              {auditPage.items.slice(0, 8).map((entry) => (
                <li key={entry.id} className="flex flex-wrap items-baseline gap-x-3 py-2 text-sm">
                  <span className="text-xs text-gray-500">
                    {entry.performedAt ? entry.performedAt.slice(0, 16).replace("T", " ") : "—"}
                  </span>
                  <span className="font-medium text-gray-900" title={entry.actionCode}>
                    {denetimIslemEtiketi(entry.actionCode)}
                  </span>
                  <span className="text-gray-600">{entry.entityType}</span>
                </li>
              ))}
            </ul>
          )}
          {canAudit && auditPage && auditPage.total > AUDIT_PAGE_SIZE && (
            <p className="mt-1 text-xs text-gray-400">
              Toplam {auditPage.total} kayıt — tamamı Denetim Kaydı sayfasında.
            </p>
          )}
        </section>
      </div>
    </main>
  )
}

/** Bilinen denetim işlem kodları Türkçe; bilinmeyen ham kalır (sahte yok). */
function denetimIslemEtiketi(code: string): string {
  const labels: Record<string, string> = {
    "question.edit": "Soru düzenleme",
    "curriculum.teaching_approval": "Konu onayı kararı",
    "admin_user_role.assign": "Rol atama",
    "admin_user_role.revoke": "Rol kaldırma",
  }
  return labels[code] ?? code
}
