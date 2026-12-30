/**
 * Üretim talebi detay görünümü (sunucu bileşeni; saf görsel katman).
 *
 * ADMIN-INTEGRATION-02: veri gösterim mantığı bu bileşende toplanır;
 * bileşen düzeyinde fixture ile test edilebilir (kişisel veri yok).
 * Veri kaynağı hâlâ public.list_question_generation_requests (gerçek RPC);
 * bu bileşen hiçbir yazma/işlem yapmaz.
 */

import Link from "next/link";

import { ADMIN_URETIM_TALEPLERI_MESSAGES } from "@/lib/admin/admin-panel-messages";
import type { UretimTalepSatiri } from "@/lib/admin/uretim-talepleri";

function toneClass(status: string | null): string {
  switch (status) {
    case "approved":
    case "completed":
      return "bg-emerald-50 text-emerald-700";
    case "pending_approval":
    case "processing":
    case "dispatched":
    case "queued":
    case "generating":
    case "reviewing":
      return "bg-amber-50 text-amber-700";
    case "failed":
    case "rejected":
    case "cancelled":
      return "bg-rose-50 text-rose-700";
    default:
      return "bg-gray-100 text-gray-700";
  }
}

export function requestStatusEtiket(status: string | null): string {
  switch (status) {
    case "pending_approval":
      return "Onay bekliyor"
    case "approved":
      return "Onaylı"
    case "rejected":
      return "Reddedildi"
    case "generating":
      return "Üretiliyor"
    case "reviewing":
      return "İncelemede"
    case "awaiting_human_approval":
      return "İnsan onayı bekliyor"
    case "placing":
      return "Yerleştiriliyor"
    case "completed":
      return "Tamamlandı"
    case "cancelled":
      return "İptal edildi"
    case "failed":
      return "Başarısız"
    default:
      return status ?? "Bilinmiyor"
  }
}

function Pill({ label, status }: { label: string; status: string | null }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-medium ${toneClass(status)}`}
    >
      <span className="text-gray-500">{label}: </span>
      {status ?? "—"}
    </span>
  );
}

function Alan({ baslik, deger }: { baslik: string; deger: string }) {
  return (
    <div>
      <p className="text-xs uppercase tracking-wide text-gray-500">{baslik}</p>
      <p className="mt-1 text-sm text-gray-900">{deger}</p>
    </div>
  );
}

export default function UretimTalepDetayView({
  row,
  providerConfigured,
  providerMessage,
  uretilenAday,
}: {
  row: UretimTalepSatiri;
  providerConfigured: boolean;
  providerMessage: string;
  /**
   * Üstteki "Üretim hattı" bölümüyle AYNI doğrulanmış kaynaktan
   * (admin_uretim_talep_detay) gelen üretilen aday sayısı. Dış üretim
   * hattında request.generated_candidate_count kolonu boru hattınca hiç
   * güncellenmez; üst blok canlı aday (staging) bağını okur. Bu alan
   * verildiğinde alt blok da AYNI sayıyı gösterir; verilmezse (170 RPC'si
   * olmayan kurulumlar) eski kolon değerine düşer.
   */
  uretilenAday?: number | null;
}) {
  const alinan =
    (row.dispatchInserted ?? 0) +
    (row.dispatchInvalid ?? 0) +
    (row.dispatchDuplicate ?? 0);
  const kalan = Math.max((row.requestedQuantity ?? 0) - alinan, 0);
  const uretilenGosterim = uretilenAday ?? row.generatedCount ?? 0;

  return (
    <div className="space-y-6">
      {!providerConfigured ? (
        <div
          className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800"
          role="status"
        >
          {providerMessage}
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <section className="rounded-2xl border border-gray-200 bg-white shadow-sm">
            <div className="border-b border-gray-100 px-6 py-4">
              <h2 className="text-base font-semibold text-gray-900">Kapsam ve üretim</h2>
            </div>
            <div className="grid gap-4 px-6 py-4 sm:grid-cols-2">
              <Alan
                baslik="Üretici / Üretim yöntemi"
                deger={
                  row.producerType === "external_batch"
                    ? "Harici üretici (toplu paket)"
                    : row.producerType === "internal_ai"
                      ? "Dahili AI üretici"
                      : "Bilinmiyor"
                }
              />
              <Alan
                baslik="Dağıtım modu"
                deger={
                  row.dispatchMode === "external_batch"
                    ? "Harici üretim"
                    : row.dispatchMode === "internal_ai"
                      ? "Dahili AI"
                      : "Bilinmiyor"
                }
              />
              <Alan
                baslik="İstenen / Alınan (dispatch kanalı) / Kalan"
                deger={`${row.requestedQuantity ?? "—"} / ${alinan} / ${kalan}`}
              />
              <Alan
                baslik="Üretilen (aday)"
                deger={String(uretilenGosterim)}
              />
            </div>
          </section>

          <section className="rounded-2xl border border-gray-200 bg-white shadow-sm">
            <div className="border-b border-gray-100 px-6 py-4">
              <h2 className="text-base font-semibold text-gray-900">Dağıtım ve iş</h2>
            </div>
            <div className="grid gap-4 px-6 py-4 sm:grid-cols-2">
              <Alan
                baslik="Dispatch sayaçları"
                deger={`istenilen ${row.dispatchRequested ?? "—"} · yerleşen ${row.dispatchInserted ?? 0} · geçersiz ${row.dispatchInvalid ?? 0} · mükerrer ${row.dispatchDuplicate ?? 0}`}
              />
              <Alan
                baslik="İş denemeleri"
                deger={`${row.aiJobAttempts ?? 0} / 3${row.aiJobErrorCode ? ` · hata: ${row.aiJobErrorCode}` : ""}`}
              />
            </div>
            {row.lastErrorMessage ? (
              <div className="border-t border-gray-100 px-6 py-4">
                <p className="text-sm text-rose-700" role="alert">
                  Teknik hata: {row.lastErrorMessage}
                </p>
              </div>
            ) : null}
          </section>

          <section className="rounded-2xl border border-gray-200 bg-white shadow-sm">
            <div className="border-b border-gray-100 px-6 py-4">
              <h2 className="text-base font-semibold text-gray-900">Bağlantılar</h2>
            </div>
            <div className="flex flex-wrap gap-3 px-6 py-4">
              <Link
                href="/admin/candidate-batches"
                className="inline-flex min-h-11 items-center rounded-xl border border-gray-200 px-4 text-sm text-gray-700 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
              >
                Aday soru paketleri
              </Link>
              {/* AK-17: "Üretim Planlayıcı" rotası hiç var olmadı (404);
                  planlama ekranı backend kararı bekliyor. Ölü link yerine
                  var olan talep listesi gösterilir. */}
              <Link
                href="/admin/uretim-talepleri"
                className="inline-flex min-h-11 items-center rounded-xl border border-gray-200 px-4 text-sm text-gray-700 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
              >
                Üretim Talepleri listesi
              </Link>
            </div>
          </section>
        </div>

        <aside className="space-y-6">
          <section className="rounded-2xl border border-gray-200 bg-white shadow-sm">
            <div className="border-b border-gray-100 px-6 py-4">
              <h2 className="text-base font-semibold text-gray-900">Durum</h2>
            </div>
            <div className="flex flex-wrap gap-2 px-6 py-4">
              <Pill
                label="Talep"
                status={requestStatusEtiket(row.requestStatus)}
              />
              <Pill label="Dispatch" status={row.dispatchStatus} />
              <Pill label="İş" status={row.aiJobStatus} />
              <Pill
                label="Paket (doğrudan bağlı)"
                status={(row.batchCount ?? 0) > 0 ? "bağlı" : "yok"}
              />
            </div>
            <div className="border-t border-gray-100 px-6 py-4">
              <p className="text-xs text-gray-500">
                Talep onayı ≠ içerik nihai onayı. Teknik hata, insan bekleme
                ve sağlayıcı yapılandırılmamış durumları ayrı gösterilir.
              </p>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}

export { ADMIN_URETIM_TALEPLERI_MESSAGES };
