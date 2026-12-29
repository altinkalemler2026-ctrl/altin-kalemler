import { kisaKimlik } from "@/lib/admin/candidate-vault-placement"
import type { KasaYerlesimHedefi } from "@/lib/admin/candidate-vault-placement"
import KasaAktarimForm from "./KasaAktarimForm"
import { haftalikKasayaAktarAction } from "./kasa-aktarim-actions"

/**
 * 178 — Aday detayında "Haftalık kasa aktarımı" bölümü (sunucu bileşeni).
 *
 * Nihai onay ÖNCESİNDE operatöre aday künyesini ve talep soy hattından
 * çözülen hedef kasayı birlikte gösterir. Onay sonrası aynı bölüm
 * kaldığı yerden (etkinleştir → yerleştir) aktarımı yürütür; tüm kapılar
 * sunucu RPC'lerinde (040/171) kalmaya devam eder.
 */

function Alan({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-gray-500">
        {label}
      </dt>
      <dd className="text-sm text-gray-900">{value || "—"}</dd>
    </div>
  )
}

function IzSatiri({
  tamam,
  baslik,
  detay,
}: {
  tamam: boolean
  baslik: string
  detay: string
}) {
  return (
    <li className="flex items-start gap-2">
      <span
        aria-hidden
        className={`mt-0.5 inline-flex h-5 w-5 items-center justify-center rounded-full text-xs font-bold ${
          tamam ? "bg-green-100 text-green-800" : "bg-gray-100 text-gray-500"
        }`}
      >
        {tamam ? "✓" : "—"}
      </span>
      <span className="text-sm text-gray-800">
        <span className="font-medium">{baslik}</span>
        <span className="ml-1 text-gray-600">{detay}</span>
      </span>
    </li>
  )
}

const DURUM_BASLIK: Record<KasaYerlesimHedefi["durum"], string> = {
  engelli: "Aktarım kapalı",
  onay_bekliyor: "Hedef kasa çözüldü — nihai onay bekleniyor",
  soru_pasif: "Soru onaylı, yayın bekliyor",
  yerlesebilir: "Yerleşime hazır",
  zaten_yerlesik: "Hedef kasada yerleşik",
}

export default function KasaAktarimBolumu({
  hedef,
  batchId,
  candidatePosition,
}: {
  hedef: KasaYerlesimHedefi
  batchId: string
  candidatePosition: number
}) {
  const engelli = hedef.durum === "engelli"
  const formGosterilir =
    hedef.durum === "soru_pasif" ||
    hedef.durum === "yerlesebilir" ||
    hedef.durum === "zaten_yerlesik"

  return (
    <section
      aria-labelledby="kasa-aktarim-baslik"
      className="rounded-lg border border-gray-200 bg-white p-5"
    >
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h3
          id="kasa-aktarim-baslik"
          className="text-lg font-semibold text-gray-900"
        >
          Haftalık kasa aktarımı
        </h3>
        <span
          className={`rounded-full px-3 py-1 text-xs font-semibold ${
            engelli
              ? "bg-red-100 text-red-800"
              : hedef.durum === "zaten_yerlesik"
                ? "bg-green-100 text-green-800"
                : "bg-amber-100 text-amber-900"
          }`}
        >
          {DURUM_BASLIK[hedef.durum]}
        </span>
      </div>

      {engelli && (
        <div
          role="alert"
          className="mb-4 rounded-md border border-red-200 bg-red-50 p-3"
        >
          <p className="text-sm font-semibold text-red-900">
            Aktarım durduruldu{hedef.sebepKodu ? ` (${hedef.sebepKodu})` : ""}:
          </p>
          <ul className="mt-1 list-disc pl-5 text-sm text-red-800">
            {hedef.sebepListesi.map((sebep, i) => (
              <li key={i}>{sebep}</li>
            ))}
          </ul>
        </div>
      )}

      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4">
        <Alan label="Aday kodu" value={hedef.adayKodu ?? kisaKimlik(hedef.stagingId)} />
        <Alan
          label="Üretim talebi"
          value={
            hedef.talepId
              ? `${kisaKimlik(hedef.talepId)}${hedef.talepDurumu ? ` (${hedef.talepDurumu})` : ""}`
              : "bağlantı yok"
          }
        />
        <Alan label="Sınıf" value={hedef.sinif !== null ? `${hedef.sinif}. sınıf` : ""} />
        <Alan label="Ders" value={hedef.ders ?? ""} />
        <Alan label="Kazanım" value={hedef.kazanım ?? ""} />
        <Alan label="Zorluk" value={hedef.zorluk ?? ""} />
        <Alan
          label="Hedef kasa"
          value={
            hedef.kasaKodu
              ? `${hedef.kasaKodu}${hedef.kasaHafta !== null ? ` • K${hedef.kasaHafta}` : ""}`
              : "çözülemedi"
          }
        />
        <Alan
          label="Alt konu"
          value={
            hedef.altKonuAdi ??
            (hedef.altKonuBelirsiz
              ? "seçilmeli"
              : hedef.altKonuSecenekleri.length > 0
                ? "seçilmeli"
                : "")
          }
        />
      </dl>

      <h4 className="mt-4 text-xs font-semibold uppercase tracking-wide text-gray-500">
        Yerleşim izi
      </h4>
      <ul className="mt-1 space-y-1" aria-live="polite">
        <IzSatiri
          tamam
          baslik="Aday"
          detay={kisaKimlik(hedef.stagingId)}
        />
        <IzSatiri
          tamam={hedef.soruOnayli}
          baslik="Onaylı soru"
          detay={
            hedef.soruId
              ? `${hedef.soruKodu ?? ""} ${kisaKimlik(hedef.soruId)}${hedef.soruAktif ? " (yayında)" : " (pasif)"}`
              : "henüz oluşmadı"
          }
        />
        <IzSatiri
          tamam={hedef.durum === "zaten_yerlesik"}
          baslik="Kasa üyeliği / yerleşim"
          detay={
            hedef.umyelikId || hedef.yerlesimId
              ? `${hedef.kasaKodu ?? "?"} • üyelik ${kisaKimlik(hedef.umyelikId)} (${hedef.umyelikDurumu ?? "?"}) • yerleşim ${kisaKimlik(hedef.yerlesimId)} (${hedef.yerlesimDurumu ?? "?"})`
              : `${hedef.kasaKodu ?? "?"} bekleniyor`
          }
        />
      </ul>

      {formGosterilir ? (
        <KasaAktarimForm
          action={haftalikKasayaAktarAction}
          hedef={hedef}
          batchId={batchId}
          candidatePosition={candidatePosition}
        />
      ) : (
        <p className="mt-4 text-sm text-gray-600">
          {engelli
            ? "Gerekçeler giderilmeden bu bölümden aktarım yapılamaz."
            : "Haftalık yerleşim düğmeleri, aday nihai onaydan geçip soru oluşturulduğunda burada görünür."}
        </p>
      )}
    </section>
  )
}
