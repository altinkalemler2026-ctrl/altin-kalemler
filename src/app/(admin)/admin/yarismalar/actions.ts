"use server"

/**
 * AK-12 P8 — Yarışma iptal action'u (migration 202 RPC'sine ince köprü).
 *
 * Katmanlar: girdi doğrulama → oturum → izin (fail-closed) → RPC.
 * Ham DB hata mesajı kullanıcıya sızmaz; bilinen "artık iptal
 * edilemez" durumu ayrı Türkçe mesaja eşlenir.
 */

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"

import {
  hasYarismaManagePermission,
  iptalYarisma,
  YARISMA_ERROR_KEYS,
} from "@/lib/admin/yarismalar"
import { createClient } from "@/lib/supabase/server"

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const MAX_REASON_LENGTH = 500

function flashUrl(id: string, params: Record<string, string>): string {
  return `/admin/yarismalar/${id}?${new URLSearchParams(params).toString()}`
}

function fail(id: string, message: string): never {
  revalidatePath("/admin/yarismalar")
  revalidatePath(`/admin/yarismalar/${id}`)
  redirect(flashUrl(id, { error: message }))
}

export async function iptalYarismaAction(formData: FormData): Promise<never> {
  const id = String(formData.get("competition_id") ?? "").trim()
  const rawReason = formData.get("reason")
  const reason =
    typeof rawReason === "string" && rawReason.trim().length > 0
      ? rawReason.trim().slice(0, MAX_REASON_LENGTH)
      : null

  if (!UUID_PATTERN.test(id)) {
    redirect(
      `/admin/yarismalar?${new URLSearchParams({ error: YARISMA_ERROR_KEYS.idInvalid }).toString()}`
    )
  }

  const supabase = await createClient()
  const { data, error } = await supabase.auth.getUser()
  if (error || !data.user) {
    redirect("/login")
  }

  if (!(await hasYarismaManagePermission())) {
    fail(id, YARISMA_ERROR_KEYS.noPermission)
  }

  const sonuc = await iptalYarisma(id, reason)

  if (!sonuc.ok) {
    fail(
      id,
      sonuc.reason === "not_cancellable"
        ? YARISMA_ERROR_KEYS.notCancellable
        : YARISMA_ERROR_KEYS.cancelError
    )
  }

  revalidatePath("/admin/yarismalar")
  revalidatePath(`/admin/yarismalar/${id}`)
  redirect(flashUrl(id, { ok: "iptal" }))
}
