import Link from "next/link";
import { redirect } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import {
  ADMIN_URETIM_TALEPLERI_MESSAGES as M,
} from "@/lib/admin/admin-panel-messages";
import {
  listUretimTalepleri,
  type UretimTalepSatiri,
} from "@/lib/admin/uretim-talepleri";

/**
 * AK-17 — Üretim Talepleri listesi (salt okunur).
 *
 * Bu liste sayfası daha önce hiç yoktu; menü ve detay bağlantıları bu
 * yüzden 404 veriyordu. Veri kaynağı mevcut `list_question_generation_requests`
 * RPC'sidir (iç izin kontrolü: ai.manage VEYA questions.approve); yeni RPC
 * yoktur. Yetkisizlikte fail-closed yönlendirme, hatada ayrı mesaj.
 */

function tarihMetni(value: string | null): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("tr-TR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Bilinen durumları Türkçeleştirir; bilinmeyen değer sahte üretilmeden gösterilir. */
function durumEtiketi(deger: string | null): string {
  if (!deger) return "—";
  return M.durumLabels[deger] ?? deger;
}

function uraticiEtiketi(deger: string | null): string {
  if (deger === "external_batch") return M.uraticiHarici;
  if (deger === "internal_ai") return M.uraticiDahili;
  return M.uraticiBilinmiyor;
}

function dagitimEtiketi(deger: string | null): string {
  if (deger === "external_batch") return M.dagitimHarici;
  if (deger === "internal_ai") return M.dagitimDahili;
  return M.uraticiBilinmiyor;
}

function alinan(row: UretimTalepSatiri): number {
  return (
    (row.dispatchInserted ?? 0) +
    (row.dispatchInvalid ?? 0) +
    (row.dispatchDuplicate ?? 0)
  );
}

export default async function UretimTalepleriListePage() {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) {
    redirect("/login");
  }

  const sonuc = await listUretimTalepleri(50);

  if (!sonuc.ok && sonuc.reason === "unauthorized") {
    redirect("/dashboard");
  }

  return (
    <main className="min-h-screen bg-gray-50 p-4 sm:p-8">
      <div className="mx-auto max-w-6xl">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-3xl font-bold text-gray-900">{M.title}</h1>
            <p className="mt-2 max-w-2xl text-sm text-gray-600">
              {M.listSubtitle}
            </p>
          </div>
          <Link
            href="/admin"
            className="rounded-xl border border-gray-300 bg-white px-4 py-2 font-medium text-gray-700 hover:bg-gray-100"
          >
            {M.backToAdmin}
          </Link>
        </header>

        {sonuc.ok === false ? (
          <div
            role="alert"
            className="rounded-2xl border border-red-200 bg-red-50 px-6 py-10 text-sm text-red-800"
          >
            {M.loadError}
          </div>
        ) : sonuc.rows.length === 0 ? (
          <div className="rounded-2xl border border-gray-200 bg-white px-6 py-10 text-center text-sm text-gray-600">
            {M.empty}
          </div>
        ) : (
          <>
            <p className="mb-3 text-xs text-gray-500">{M.listIntro}</p>
            <div className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm">
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-gray-200 text-sm">
                  <caption className="sr-only">{M.tableTitle}</caption>
                  <thead className="bg-gray-50 text-left text-xs uppercase text-gray-500">
                    <tr>
                      <th className="px-4 py-3">{M.colTalep}</th>
                      <th className="px-4 py-3">{M.colDurum}</th>
                      <th className="px-4 py-3">{M.colUretim}</th>
                      <th className="px-4 py-3">{M.colDagitim}</th>
                      <th className="px-4 py-3">{M.colIz}</th>
                      <th className="px-4 py-3">{M.colTarih}</th>
                      <th className="px-4 py-3 text-right">{M.detayLink}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {sonuc.rows.map((row) => {
                      const alinanDeger = alinan(row);
                      const kalan = Math.max(
                        (row.requestedQuantity ?? 0) - alinanDeger,
                        0,
                      );
                      return (
                        <tr key={row.requestId}>
                          <td className="px-4 py-3">
                            <span className="block font-semibold text-gray-900">
                              {uraticiEtiketi(row.producerType)}
                            </span>
                            <span className="block text-xs text-gray-500">
                              {dagitimEtiketi(row.dispatchMode)}
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className="inline-flex rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-medium text-gray-700"
                              title={row.requestStatus ?? undefined}
                            >
                              {durumEtiketi(row.requestStatus)}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-gray-700">
                            {M.istenen}: {row.requestedQuantity ?? "—"} ·{" "}
                            {M.alinan}: {alinanDeger} · {M.kalan}: {kalan}
                          </td>
                          <td className="px-4 py-3">
                            <span title={row.dispatchStatus ?? undefined}>
                              {durumEtiketi(row.dispatchStatus)}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-gray-700">
                            <span title={row.aiJobStatus ?? undefined}>
                              {M.isDurumu}: {durumEtiketi(row.aiJobStatus)}
                            </span>
                            <br />
                            <span
                              className="text-xs text-gray-500"
                              title={row.batchId ?? undefined}
                            >
                              {M.paket}:{" "}
                              {(row.batchCount ?? 0) > 0
                                ? `${M.paketVar} (${row.batchCount})`
                                : M.paketYok}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-xs text-gray-500">
                            {tarihMetni(row.createdAt)}
                            <br />
                            {tarihMetni(row.updatedAt)}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <Link
                              href={`/admin/uretim-talepleri/${row.requestId}`}
                              className="inline-flex min-h-11 items-center rounded-xl border border-gray-200 px-3 text-sm font-medium text-gray-700 hover:bg-gray-50"
                            >
                              {M.detayLink} →
                            </Link>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
