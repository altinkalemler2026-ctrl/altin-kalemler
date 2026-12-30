import { redirect } from "next/navigation"

import Link from "next/link"
import { Alert } from "@/components/ui/Alert"
import { Card } from "@/components/ui/Card"
import { EmptyState } from "@/components/ui/EmptyState"
import { fetchGamificationProfile } from "@/lib/gamification/service"
import type { GamificationProfile } from "@/lib/gamification/types"
import { createClient } from "@/lib/supabase/server"

/**
 * AK-18 — Rozet Duvarı.
 *
 * Yalnız gerçek `student_badges` verisini RPC allowlist eşleyicisinden
 * (fetchGamificationProfile) geçerek gösterir. Sahte rozet üretilmez;
 * rozet yoksa açık boş durum gösterilir. Ham servis hatası UI'a sızmaz.
 */

export const metadata = {
  title: "Rozetler — Altın Kalemler",
}

function formatGrantedAt(value: string | null): string {
  if (!value) return "Kazanım tarihi kayıtlı değil"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "Kazanım tarihi kayıtlı değil"
  return new Intl.DateTimeFormat("tr-TR", { dateStyle: "long" }).format(date)
}

export default async function RozetlerPage() {
  const supabase = await createClient()

  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    redirect("/login")
  }

  let profile: GamificationProfile | null = null
  let loadFailed = false
  try {
    profile = await fetchGamificationProfile(supabase)
  } catch {
    loadFailed = true
  }

  return (
    <main className="mx-auto w-full max-w-3xl p-6">
      <p className="text-sm font-medium text-ink-muted">Öğrenci / Rozetler</p>
      <h1 className="mt-2 text-2xl font-bold text-ink">Rozet Duvarı</h1>
      <p className="mt-1 text-sm text-ink-muted">
        Rozetler yalnız gerçek kazanımların ardından burada görünür.
      </p>

      {loadFailed && (
        <div className="mt-6">
          <Alert variant="danger" title="Rozetler yüklenemedi">
            Rozetler şu anda görüntülenemiyor. Lütfen tekrar deneyin.
          </Alert>
        </div>
      )}

      {!loadFailed && profile && profile.badges.length === 0 && (
        <div className="mt-6">
          <EmptyState
            title="Henüz rozet kazanılmadı"
            description="İlk rozetini kazanmak için antrenmanını tamamla; kazandığın rozetler burada listelenecek."
            action={
              <Link
                href="/training"
                className="inline-flex min-h-11 items-center rounded-xl bg-navy-800 px-4 text-sm font-semibold text-white transition hover:bg-navy-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
              >
                Antrenmana başla
              </Link>
            }
          />
        </div>
      )}

      {!loadFailed && profile && profile.badges.length > 0 && (
        <ul className="mt-6 grid gap-3 sm:grid-cols-2" aria-label="Kazanılan rozetler">
          {profile.badges.map((badge) => (
            <li key={badge.badgeCode}>
              <Card padding="sm">
                <h2 className="text-base font-semibold text-ink">{badge.name}</h2>
                <p className="mt-1 text-sm text-ink-muted">
                  {formatGrantedAt(badge.grantedAt)}
                </p>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </main>
  )
}
