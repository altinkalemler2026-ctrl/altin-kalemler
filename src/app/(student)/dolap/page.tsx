import { redirect } from "next/navigation"

import AvatarPicker from "@/components/student/AvatarPicker"
import { Alert } from "@/components/ui/Alert"
import { Card } from "@/components/ui/Card"
import { EmptyState } from "@/components/ui/EmptyState"
import {
  fetchAvatarCatalog,
  fetchOwnProfileSummary,
} from "@/lib/profile/service"
import type { AvatarCatalog, OwnProfileSummary } from "@/lib/profile/types"
import { createClient } from "@/lib/supabase/server"

import { selectAvatarAction } from "../profile/actions"

/**
 * AK-18 — Akademi Dolabı.
 *
 * Karakter seçimi GERÇEK altyapıya bağlıdır (Faz 10 avatar kataloğu ve
 * select_own_avatar RPC'si; profil sayfasıyla aynı sunucu eylemi).
 * Kıyafet/kozmetik kısmı için ürün okuma yolu YOKTUR: sahte kıyafet,
 * sahte karakter veya sahte sahiplik gösterilmez; bölüm "V2'de planlanıyor"
 * durumu olarak açıkça işaretlenir.
 */

export const metadata = {
  title: "Dolap — Altın Kalemler",
}

export default async function DolapPage() {
  const supabase = await createClient()

  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    redirect("/login")
  }

  let summary: OwnProfileSummary | null = null
  let summaryFailed = false
  try {
    summary = await fetchOwnProfileSummary(supabase, user.id)
  } catch {
    summaryFailed = true
  }

  let catalog: AvatarCatalog | null = null
  try {
    catalog = await fetchAvatarCatalog(supabase)
  } catch {
    catalog = null
  }

  return (
    <main className="mx-auto w-full max-w-3xl p-6">
      <p className="text-sm font-medium text-ink-muted">Öğrenci / Dolap</p>
      <h1 className="mt-2 text-2xl font-bold text-ink">Dolap</h1>
      <p className="mt-1 text-sm text-ink-muted">
        Karakterini seç; kıyafet ve kozmetikler V2 hazırlık kapsamındadır.
      </p>

      <section aria-labelledby="karakter-heading" className="mt-6">
        <Card padding="sm">
          <h2 id="karakter-heading" className="text-lg font-semibold text-ink">
            Karakterin
          </h2>

          {summaryFailed ? (
            <div className="mt-3">
              <Alert variant="danger" title="Profil yüklenemedi">
                Profilin şu anda görüntülenemiyor. Lütfen tekrar deneyin.
              </Alert>
            </div>
          ) : summary && catalog && catalog.status === "empty" ? (
            <div className="mt-3">
              <EmptyState
                title="Karakterler hazırlanıyor"
                description="Karakter kataloğu hazır olduğunda buradan seçim yapabileceksin."
              />
            </div>
          ) : summary && catalog ? (
            <div className="mt-3">
              <AvatarPicker
                options={catalog.options}
                currentCode={summary.avatar?.code ?? null}
                action={selectAvatarAction}
              />
            </div>
          ) : (
            <div className="mt-3">
              <Alert variant="warning" title="Karakter listesi yüklenemedi">
                Karakterler şu anda gösterilemiyor. Lütfen tekrar dene.
              </Alert>
            </div>
          )}
        </Card>
      </section>

      <section aria-labelledby="kiyafet-heading" className="mt-6">
        <Card padding="sm">
          <h2 id="kiyafet-heading" className="text-lg font-semibold text-ink">
            Kıyafet ve kozmetikler
          </h2>
          <p className="mt-2 text-sm text-ink-muted">
            Bu bölüm henüz açılmadı ve &quot;V2&quot; planlamasındadır. Kıyafet
            kazanma, satın alma veya giydirme akışı tasarlanıp onaylanmadan
            burada hiçbir öğe listelenmez.
          </p>
        </Card>
      </section>
    </main>
  )
}
