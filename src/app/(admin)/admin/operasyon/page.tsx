import Link from "next/link"
import { redirect } from "next/navigation"

import {
  getOperasyonSagligi,
  hasOperasyonPermission,
  OPERASYON_MESSAGES as OM,
  sureMetni,
  type OperasyonSagligi,
} from "@/lib/admin/operasyon"

function SayacKart({ etiket, deger }: { etiket: string; deger: string | number }) {
  return (
    <div className="rounded border border-gray-200 bg-white p-4">
      <div className="text-xs uppercase text-gray-500">{etiket}</div>
      <div className="mt-1 text-2xl font-semibold text-gray-900">{deger}</div>
    </div>
  )
}

function SayilarOzeti({ sayilar }: { sayilar: Record<string, number> }) {
  const entries = Object.entries(sayilar)
  if (entries.length === 0) return <span className="text-sm text-gray-500">{OM.empty}</span>
  return (
    <span className="text-sm text-gray-700">
      {entries.map(([durum, adet], i) => (
        <span key={durum}>
          {i > 0 ? ", " : ""}
          {durum}: <b>{adet}</b>
        </span>
      ))}
    </span>
  )
}

function KuyrukRozet({ durum }: { durum: string }) {
  const aktif = durum === "calisiyor"
  return (
    <span
      className={
        aktif
          ? "inline-flex rounded-full bg-green-100 px-3 py-0.5 text-xs font-medium text-green-800"
          : "inline-flex rounded-full bg-amber-100 px-3 py-0.5 text-xs font-medium text-amber-800"
      }
    >
      {durum}
    </span>
  )
}

function CanliRozet({ canli }: { canli: boolean }) {
  return (
    <span
      className={
        canli
          ? "inline-flex rounded-full bg-green-100 px-3 py-0.5 text-xs font-medium text-green-800"
          : "inline-flex rounded-full bg-red-100 px-3 py-0.5 text-xs font-medium text-red-800"
      }
    >
      {canli ? OM.canliLabel : OM.oluLabel}
    </span>
  )
}

function HataOrnekleri({ ornekler }: { ornekler: Array<Record<string, string | null>> }) {
  if (ornekler.length === 0) return null
  return (
    <ul className="mt-2 space-y-1 text-xs text-gray-600">
      {ornekler.map((ornek, i) => (
        <li key={i} className="truncate">
          {[ornek.tur, ornek.gate_key, ornek.error_code, ornek.aday_kodu, ornek.error_message ?? ornek.detay]
            .filter(Boolean)
            .join(" — ") || "—"}
        </li>
      ))}
    </ul>
  )
}

function Ozet({ saglik }: { saglik: OperasyonSagligi }) {
  const g = saglik.geninlik
  return (
    <div className="space-y-10">
      <section>
        <h2 className="mb-2 text-base font-semibold text-gray-900">{OM.kuyruklarTitle}</h2>
        {saglik.kuyruklar.length === 0 ? (
          <p className="text-sm text-gray-500">{OM.empty}</p>
        ) : (
          <div className="overflow-x-auto rounded border border-gray-200">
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
                {saglik.kuyruklar.map((k) => (
                  <tr key={k.kuyruk} className="border-b border-gray-100">
                    <td className="px-3 py-2 font-medium">{k.kuyruk}</td>
                    <td className="px-3 py-2"><KuyrukRozet durum={k.durum} /></td>
                    <td className="max-w-md truncate px-3 py-2 text-gray-600">{k.gerekce ?? "—"}</td>
                    <td className="px-3 py-2 text-xs text-gray-500">{k.guncellendi_at ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <h2 className="mb-2 text-base font-semibold text-gray-900">{OM.geninlikTitle}</h2>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          <SayacKart etiket={OM.gateKosLabel} deger={g.gate_koslari_acik} />
          <SayacKart etiket={OM.recalcLabel} deger={g.recalc_bekleyen} />
          <SayacKart etiket={OM.dagitimLabel} deger={g.dagitim_aktif} />
        </div>
        <div className="mt-4 space-y-2 rounded border border-gray-200 bg-white p-4">
          <div>
            <span className="mr-2 text-xs uppercase text-gray-500">{OM.aiJobsLabel}:</span>
            <SayilarOzeti sayilar={g.ai_jobs} />
          </div>
          <div>
            <span className="mr-2 text-xs uppercase text-gray-500">{OM.gateGorevLabel}:</span>
            <SayilarOzeti sayilar={g.gate_gorevleri} />
          </div>
          <div>
            <span className="mr-2 text-xs uppercase text-gray-500">{OM.denetimKalemLabel}:</span>
            <SayilarOzeti sayilar={g.denetim_kalemleri} />
          </div>
        </div>
      </section>

      <section>
        <h2 className="mb-2 text-base font-semibold text-gray-900">{OM.yasTitle}</h2>
        <div className="grid grid-cols-3 gap-4">
          <SayacKart etiket={OM.aiJobsLabel} deger={sureMetni(saglik.yas.ai_job)} />
          <SayacKart etiket={OM.gateGorevLabel} deger={sureMetni(saglik.yas.gate_gorev)} />
          <SayacKart etiket={OM.denetimKalemLabel} deger={sureMetni(saglik.yas.denetim_kalem)} />
        </div>
      </section>

      <section>
        <h2 className="mb-2 text-base font-semibold text-gray-900">{OM.aktifIslerTitle}</h2>
        {saglik.aktif_isler.length === 0 ? (
          <p className="text-sm text-gray-500">{OM.empty}</p>
        ) : (
          <div className="overflow-x-auto rounded border border-gray-200">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50 text-left text-xs uppercase text-gray-500">
                <tr>
                  <th className="px-3 py-2">{OM.turLabel}</th>
                  <th className="px-3 py-2">{OM.grupLabel}</th>
                  <th className="px-3 py-2">{OM.kuyrukLabel}</th>
                  <th className="px-3 py-2">{OM.durumLabel}</th>
                  <th className="px-3 py-2">{OM.islenenLabel}/{OM.toplamLabel}</th>
                  <th className="px-3 py-2">{OM.atlananLabel}</th>
                  <th className="px-3 py-2">{OM.hataLabel}</th>
                </tr>
              </thead>
              <tbody>
                {saglik.aktif_isler.map((is) => (
                  <tr key={is.id} className="border-b border-gray-100">
                    <td className="px-3 py-2">{is.tur}</td>
                    <td className="px-3 py-2">{is.grup}</td>
                    <td className="px-3 py-2">{is.kuyruk}</td>
                    <td className="px-3 py-2">{is.durum}</td>
                    <td className="px-3 py-2">{is.islenen}/{is.toplam}</td>
                    <td className="px-3 py-2">{is.atlanan}</td>
                    <td className="px-3 py-2">{is.hata}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <h2 className="mb-2 text-base font-semibold text-gray-900">{OM.hatalarTitle}</h2>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <SayacKart etiket={OM.aiJobHataLabel} deger={saglik.hatalar.ai_job_hata} />
          <SayacKart etiket={OM.gateGorevHataLabel} deger={saglik.hatalar.gate_gorev_hata} />
          <SayacKart etiket={OM.denetimKalemHataLabel} deger={saglik.hatalar.denetim_kalem_hata} />
          <SayacKart etiket={OM.dagitimHataLabel} deger={saglik.hatalar.dagitim_hata} />
        </div>
        <h3 className="mt-4 text-sm font-medium text-gray-700">{OM.orneklerTitle}</h3>
        <HataOrnekleri ornekler={[...saglik.hatalar.gate_gorev_ornekleri, ...saglik.hatalar.denetim_kalem_ornekleri]} />
      </section>

      <section>
        <h2 className="mb-2 text-base font-semibold text-gray-900">{OM.calisanlarTitle}</h2>
        {saglik.calisanlar.length === 0 ? (
          <p className="text-sm text-gray-500">{OM.empty}</p>
        ) : (
          <div className="overflow-x-auto rounded border border-gray-200">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50 text-left text-xs uppercase text-gray-500">
                <tr>
                  <th className="px-3 py-2">{OM.workerLabel}</th>
                  <th className="px-3 py-2">{OM.turLabel}</th>
                  <th className="px-3 py-2">{OM.kuyrukLabel}</th>
                  <th className="px-3 py-2">{OM.modelLabel}</th>
                  <th className="px-3 py-2">{OM.durumLabel}</th>
                  <th className="px-3 py-2">{OM.canliLabel}</th>
                  <th className="px-3 py-2">{OM.guncellendiLabel}</th>
                </tr>
              </thead>
              <tbody>
                {saglik.calisanlar.map((c) => (
                  <tr key={c.worker_id} className="border-b border-gray-100">
                    <td className="px-3 py-2 font-mono text-xs">{c.worker_id}</td>
                    <td className="px-3 py-2">{c.tur}</td>
                    <td className="px-3 py-2">{c.kuyruk ?? "—"}</td>
                    <td className="max-w-[16rem] truncate px-3 py-2 text-xs">{c.model ?? "—"}</td>
                    <td className="px-3 py-2">{c.durum}</td>
                    <td className="px-3 py-2"><CanliRozet canli={c.canli} /></td>
                    <td className="px-3 py-2 text-xs text-gray-500">{c.guncellendi_at ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}

export default async function OperasyonSagligiPage() {
  if (!(await hasOperasyonPermission())) {
    redirect("/dashboard")
  }

  const saglik = await getOperasyonSagligi()

  return (
    <main className="mx-auto max-w-6xl p-6">
      <header className="mb-6">
        <Link href="/admin" className="text-sm text-gray-500 hover:underline">
          {OM.backToAdmin}
        </Link>
        <h1 className="mt-1 text-2xl font-semibold text-gray-900">{OM.title}</h1>
        <p className="mt-1 text-sm text-gray-600">{OM.subtitle}</p>
        {saglik?.uretilme_at ? (
          <p className="mt-1 text-xs text-gray-400">
            {OM.uretilmeLabel}: {saglik.uretilme_at}
          </p>
        ) : null}
      </header>

      {saglik === null ? (
        <div
          role="alert"
          className="rounded border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800"
        >
          {OM.loadError}
        </div>
      ) : (
        <Ozet saglik={saglik} />
      )}
    </main>
  )
}
