import { Card } from "@/components/ui/Card"
import { Skeleton } from "@/components/ui/Skeleton"

/** Rozet duvarı yükleniyor durumu: gerçek veri gelene kadar iskelet. */
export default function RozetlerLoading() {
  return (
    <main className="mx-auto w-full max-w-3xl p-6" aria-busy="true">
      <Skeleton lines={1} className="w-40" />
      <div className="mt-6 grid gap-3 sm:grid-cols-2">
        <Card padding="sm">
          <Skeleton lines={2} />
        </Card>
        <Card padding="sm">
          <Skeleton lines={2} />
        </Card>
      </div>
    </main>
  )
}
