import Link from "next/link";

import { ADMIN_URETIM_TALEPLERI_MESSAGES } from "@/lib/admin/admin-panel-messages";
import {
  getUretimTalepDetay,
  getUretimTalepDetay170,
  getProductionStatusForUi,
} from "@/lib/admin/uretim-talepleri";
import UretimTalepDetayView from "./UretimTalepDetayView";
import PlanCeoBolumu from "./PlanCeoBolumu";

export default async function UretimTalepDetayPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [result, provider, detay170] = await Promise.all([
    getUretimTalepDetay(id),
    getProductionStatusForUi(),
    getUretimTalepDetay170(id).catch(() => null),
  ]);

  return (
    <section className="admin-surface__content space-y-6">
      <header className="space-y-2">
        <p className="text-sm text-gray-600">
          <Link href="/admin/uretim-talepleri" className="underline hover:no-underline">
            {ADMIN_URETIM_TALEPLERI_MESSAGES.title}
          </Link>{" "}
          / Talep detayı
        </p>
        <h1 className="text-2xl font-semibold text-gray-900">Talep detayı</h1>
        <p className="text-sm text-gray-600">
          Talep ID: <code>{id}</code>
        </p>
      </header>

      {result.ok ? (
        <>
          {detay170 ? <PlanCeoBolumu requestId={id} detay={detay170} /> : null}
          <UretimTalepDetayView
            row={result.rows[0]}
            providerConfigured={provider.configured}
            providerMessage={provider.message}
            uretilenAday={detay170?.uretilen ?? null}
          />
        </>
      ) : (
        <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm" role="alert">
          <p className="text-sm text-gray-700">
            Talep bulunamadı veya okunamadı. Liste sayfasından geçerli bir talep seçin.
          </p>
          <Link
            href="/admin/uretim-talepleri"
            className="mt-4 inline-flex min-h-11 items-center rounded-xl border border-gray-200 px-4 text-sm font-medium text-gray-700 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
          >
            {ADMIN_URETIM_TALEPLERI_MESSAGES.title}
          </Link>
        </div>
      )}
    </section>
  );
}
