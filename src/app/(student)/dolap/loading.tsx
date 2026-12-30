import { Card } from "@/components/ui/Card"
import { Skeleton } from "@/components/ui/Skeleton"

/** Dolap yükleniyor durumu: karakter seçimi gelene kadar iskelet. */
export default function DolapLoading() {
  return (
    <main className="mx-auto w-full max-w-3xl p-6" aria-busy="true">
      <Skeleton lines={1} className="w-32" />
      <div className="mt-6 space-y-6">
        <Card padding="sm">
          <Skeleton lines={3} />
        </Card>
        <Card padding="sm">
          <Skeleton lines={2} />
        </Card>
      </div>
    </main>
  )
}
