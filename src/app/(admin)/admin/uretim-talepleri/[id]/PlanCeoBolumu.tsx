/**
 * 170 — Talep detayında plan + CEO görevi teslim bölümü (sunucu bileşeni).
 *
 * Saf gösterim + iki sunucu eylemi (onayla&CEO'ya gönder / senkronize).
 * admin_uretim_talep_detay yoksa (ana stack) sayfa bu bölümü hiç basmaz.
 * UretimTalepDetayView'ın fixture testlerini korumak için ayrı dosyadadır.
 */

import Link from "next/link";

import {
  onaylaVeCEOyaGonderAction,
  senkronizeCeoAction,
} from "./actions";
import type { TalepDetay170 } from "@/lib/admin/uretim-talepleri";

const INPUT_CLASS =
  "w-full min-h-11 rounded-xl border border-gray-300 px-3 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600";
const BUTTON_CLASS =
  "inline-flex min-h-11 items-center gap-2 rounded-xl bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600";
const BUTTON_SECONDARY_CLASS =
  "inline-flex min-h-11 items-center gap-2 rounded-xl border border-gray-200 px-4 text-sm font-medium text-gray-700 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600";

function Sayac({ baslik, deger, alt }: { baslik: string; deger: number | null; alt?: string }) {
  return (
    <div className="rounded-xl border border-gray-200 bg-gray-50 px-3 py-2">
      <p className="text-xs uppercase tracking-wide text-gray-500">{baslik}</p>
      <p className="mt-1 text-xl font-semibold text-gray-900">{deger ?? 0}</p>
      {alt ? <p className="text-[11px] text-gray-500">{alt}</p> : null}
    </div>
  );
}

function CEO_DURUM_ETIKETI(durum: string | null): string {
  switch (durum) {
    case "queued":
      return "Kuyrukta";
    case "todo":
      return "Yapılacaklarda";
    case "in_progress":
      return "Çalışıyor";
    case "in_review":
      return "İncelemede";
    case "done":
      return "Tamamlandı";
    case "blocked":
      return "Engelli";
    case "gorev_acilamadi":
      return "Görev açılamadı";
    case "onay_basarisiz":
      return "Onay başarısız";
    case "durum_okunamadi":
      return "Durum okunamadı";
    case "gorevi_kabul_etmez":
      return "Talep göreve uygun değil";
    default:
      return durum ?? "—";
  }
}

export default function PlanCeoBolumu({
  requestId,
  detay,
}: {
  requestId: string;
  detay: TalepDetay170;
}) {
  const gorevVerilebilir =
    (detay.durum === "pending_approval" || detay.durum === "approved") &&
    !detay.ceo_task_id;

  return (
    <div className="space-y-6">
      {/* Aşama sayaçları — teslim ekranı çekirdeği */}
      <section className="rounded-2xl border border-gray-200 bg-white shadow-sm">
        <div className="border-b border-gray-100 px-6 py-4">
          <h2 className="text-base font-semibold text-gray-900">
            Üretim hattı — aşamalar
            {detay.kasa_kodu ? (
              <span className="ml-2 rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600">
                {detay.kasa_kodu}
              </span>
            ) : null}
          </h2>
        </div>
        <div className="grid grid-cols-2 gap-3 px-6 py-4 sm:grid-cols-3 lg:grid-cols-6">
          <Sayac baslik="İstenen" deger={detay.istenen} />
          <Sayac baslik="Üretilen" deger={detay.uretilen} alt="aday — kayıtlı sayaç ile bağlı adaydan büyük olanı" />
          <Sayac baslik="Talebe bağlı aday" deger={detay.talebe_bagli_aday} alt="talep kimliğine bağlı benzersiz staging kaydı" />
          <Sayac baslik="Denetimdeki aday" deger={detay.denetimdeki_aday} alt="canlı — denetim hattında" />
          <Sayac baslik="Denetim görevi" deger={detay.gorev_bekleyen} alt={`bekleyen / ${detay.gorev_toplam ?? 0} toplam`} />
          <Sayac baslik="Plan inceleme payı" deger={detay.plan_inceleme_payi} alt="talepteki statik plan paylaşımı (canlı değil)" />
          <Sayac baslik="Onaylanan" deger={detay.onaylanan} />
          <Sayac baslik="Kasaya yerleşen" deger={detay.kasaya_yerlesen} />
          <Sayac baslik="Reddedilen" deger={detay.reddedilen} />
        </div>
        {detay.gorevli_ogretmen ? (
          <div className="border-t border-gray-100 px-6 py-3 text-sm text-gray-700">
            Görevli öğretmen: <strong>{detay.gorevli_ogretmen}</strong>
            {detay.onaylayan ? ` · Onaylayan: ${detay.onaylayan}` : ""}
            {detay.onay_zamani ? ` · ${detay.onay_zamani}` : ""}
          </div>
        ) : null}
      </section>

      {/* Plan satırları (alt konu kimlikleriyle) */}
      {detay.plan_rows.length > 0 ? (
        <section className="rounded-2xl border border-gray-200 bg-white shadow-sm">
          <div className="border-b border-gray-100 px-6 py-4">
            <h2 className="text-base font-semibold text-gray-900">Plan satırları</h2>
          </div>
          <div className="overflow-x-auto px-6 py-4">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-gray-500">
                  <th className="py-2 pr-4 font-semibold">Konu / Alt konu</th>
                  <th className="py-2 pr-4 font-semibold">Zorluk</th>
                  <th className="py-2 pr-4 text-right font-semibold">Seçilen</th>
                  <th className="py-2 font-semibold">Alt konu kimliği</th>
                </tr>
              </thead>
              <tbody>
                {detay.plan_rows.map((r, i) => (
                  <tr key={`${r.alt_konu_id}-${i}`} className="border-t border-gray-100">
                    <td className="py-2 pr-4 text-gray-900">
                      {r.konu_adi ?? "—"}
                      {r.alt_konu_adi ? ` → ${r.alt_konu_adi}` : ""}
                    </td>
                    <td className="py-2 pr-4 text-gray-700">{r.zorluk ?? "—"}</td>
                    <td className="py-2 pr-4 text-right text-gray-900">{r.secilen ?? 0}</td>
                    <td className="py-2 font-mono text-xs text-gray-500">{r.alt_konu_id}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {detay.plan_notu ? (
              <p className="mt-3 text-xs text-gray-500">Plan notu: {detay.plan_notu}</p>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* Üretim talimatı + boş şablon indirme (170-B) */}
      <section className="rounded-2xl border border-gray-200 bg-white shadow-sm">
        <div className="border-b border-gray-100 px-6 py-4">
          <h2 className="text-base font-semibold text-gray-900">
            Üretim talimatı ve soru şablonu
          </h2>
        </div>
        <div className="space-y-3 px-6 py-4">
          <p className="text-sm text-gray-700">
            Bu talebin sınıf, ders, hafta, kasa, alt konu, kazanım, zorluk ve
            adet bilgileriyle doldurulmuş talimat paketini indirin. Paket aynı
            hâliyle ChatGPT&apos;ye, NotebookLM&apos;e veya uzman öğretmene
            verilebilir; doldurulan aday paketi{" "}
            <Link
              className="font-medium text-indigo-700 underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
              href="/admin/uretim-talepleri/yukle"
            >
              Aday Paketi Yükle
            </Link>{" "}
            ekranından geri yüklenir.
          </p>
          <div className="flex flex-wrap gap-3">
            <a
              href={`/admin/uretim-talepleri/${requestId}/uretim-talimati`}
              className={BUTTON_CLASS}
            >
              Üretim talimatı (.md) indir
            </a>
            <a
              href={`/admin/uretim-talepleri/${requestId}/uretim-talimati?format=json`}
              className={BUTTON_SECONDARY_CLASS}
            >
              Talimat (.json) indir
            </a>
            <a
              href={`/admin/uretim-talepleri/${requestId}/uretim-talimati?format=sablon`}
              className={BUTTON_SECONDARY_CLASS}
            >
              Boş soru şablonu (.md) indir
            </a>
          </div>
        </div>
      </section>

      {/* CEO görevi */}
      <section className="rounded-2xl border border-gray-200 bg-white shadow-sm">
        <div className="border-b border-gray-100 px-6 py-4">
          <h2 className="text-base font-semibold text-gray-900">CEO görevi</h2>
        </div>
        <div className="space-y-3 px-6 py-4">
          {detay.ceo_task_id ? (
            <>
              <p className="text-sm text-gray-900">
                Görev kimliği:{" "}
                <code className="rounded bg-gray-100 px-1.5 py-0.5 text-xs">
                  {detay.ceo_task_id}
                </code>{" "}
                <span className="ml-1 rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700">
                  {CEO_DURUM_ETIKETI(detay.ceo_task_state)}
                </span>
              </p>
              {detay.ceo_task_reason ? (
                <p className="text-sm text-gray-700">Son not/gerekçe: {detay.ceo_task_reason}</p>
              ) : null}
              {detay.ceo_task_linked_at ? (
                <p className="text-xs text-gray-500">Bağlanma: {detay.ceo_task_linked_at}</p>
              ) : null}
              <form action={senkronizeCeoAction}>
                <input type="hidden" name="requestId" value={requestId} />
                <button type="submit" className={BUTTON_SECONDARY_CLASS}>
                  CEO durumunu şimdi sorgula
                </button>
              </form>
            </>
          ) : (
            <p className="text-sm text-gray-700">
              Bu talebe bağlı CEO görevi yok.
              {detay.ceo_task_state ? (
                <>
                  {" "}Son deneme durumu:{" "}
                  <strong>{CEO_DURUM_ETIKETI(detay.ceo_task_state)}</strong>
                  {detay.ceo_task_reason ? ` — ${detay.ceo_task_reason}` : ""}
                </>
              ) : null}
            </p>
          )}

          {gorevVerilebilir ? (
            <form action={onaylaVeCEOyaGonderAction} className="mt-4 grid gap-3 rounded-xl border border-indigo-100 bg-indigo-50/50 p-4">
              <input type="hidden" name="requestId" value={requestId} />
              <label className="grid gap-1.5 text-sm">
                <span className="font-medium text-gray-800">Görevli öğretmen</span>
                <input
                  type="text"
                  name="teacherName"
                  defaultValue="Matematik Öğretmeni"
                  maxLength={120}
                  className={INPUT_CLASS}
                  required
                />
                <span className="text-xs text-gray-500">
                  Onay (mevcut yetki kurallarıyla) verilir ve tek CEO ana görev kartı
                  açılır. Çift tıklama ikinci görevi açmaz.
                </span>
              </label>
              <div>
                <button type="submit" className={BUTTON_CLASS}>
                  Onayla ve CEO&apos;ya gönder
                </button>
              </div>
            </form>
          ) : detay.durum === "pending_approval" && !detay.ceo_task_id ? (
            <p className="text-xs text-gray-500">
              Onay için admin (ai.manage / questions.approve) yetkisi gerekir.
            </p>
          ) : null}
        </div>
      </section>
    </div>
  );
}
