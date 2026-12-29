"use server"

/**
 * 178 — Aday detayından haftalık kasaya aktarım sunucu aksiyonu.
 *
 * SÖZLEŞME:
 *  1. HEDEF SUNUCUDA ÇÖZÜLÜR: Kasa asla formdan gelmez; her çağrıda
 *     `admin_candidate_vault_hedefi` (178, salt okunur) ile adayın bağlı
 *     üretim talebinin vault_id'sinden yeniden çözülür. Engelli durumda
 *     hiçbir yazıcı RPC'ye gidilmez; somut gerekçe gösterilir.
 *  2. KAPILAR BAYPAS EDİLMEZ: Nihai onay (review_and_promote), yayın
 *     (040 activate) ve yerleşim kapısı (171 weekly_placement_gate) kendi
 *     RPC'lerinde fail-closed çalışmaya devam eder; bu aksiyon yalnız
 *     sıraya koyar. place_question_in_weekly_vault kapıyı kilit altında
 *     YENİDEN koşar ve mükerrer yerleşimde 'already' döner (artış 0).
 *  3. KALDIĞI YERDEN DEVAM: Soru oluşmuş ama yerleşmemişse yalnız yerleşim
 *     adımı ilerler; soru pasifse önce 040 yayını denenir (040 da
 *     'already_active' ile idempotenttir).
 *  4. İZLENEBİLİRLİK: Başarı flash'ı aday → soru → kasa + üyelik ve
 *     yerleşim kimliklerini taşır.
 *  5. NEXT 16 KISITI: "use server" modülünde dışa yalnız async fonksiyon.
 */

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { resolveCandidateVaultPlacement } from "@/lib/admin/candidate-vault-placement"

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type GenericRpc = (
  functionName: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message: string } | null }>

function readField(formData: FormData, key: string): string {
  const value = formData.get(key)
  return typeof value === "string" ? value : ""
}

function detailPath(batchId: string, candidatePosition: string): string {
  const base = `/admin/candidate-batches/${batchId}`
  const params = new URLSearchParams()
  if (/^\d{1,4}$/.test(candidatePosition)) {
    params.set("candidate", candidatePosition)
  }
  const qs = params.toString()
  return qs ? `${base}?${qs}` : base
}

function flash(
  path: string,
  kind: "ok" | "error",
  message: string,
): never {
  const params = new URLSearchParams()
  params.set(kind, message)
  redirect(`${path}${path.includes("?") ? "&" : "?"}${params.toString()}`)
}

function kisa(id: string | null): string {
  if (!id) return "—"
  return `${id.slice(0, 8)}…${id.slice(-4)}`
}

/** 171 kapı/pilot RPC mesajını kullanıcı-safe Türkçe özete indirger. */
function rpcMessage(error: { message: string }): string {
  const raw = error.message
  const firstLine = raw.split("\n")[0]?.trim() ?? ""
  return firstLine.length > 240 ? `${firstLine.slice(0, 240)}…` : firstLine
}

export async function haftalikKasayaAktarAction(
  formData: FormData,
): Promise<void> {
  const stagingId = readField(formData, "stagingQuestionId")
  const batchId = readField(formData, "batchId")
  const candidatePosition = readField(formData, "candidatePosition")
  const secilenAltKonu = readField(formData, "subtopicId")

  const path = detailPath(batchId, candidatePosition)
  const fail: (message: string) => never = (message) =>
    flash(path, "error", message)

  if (!UUID_PATTERN.test(stagingId) || !/^[0-9a-f-]{36}$/i.test(batchId)) {
    fail("Aktarım isteği geçersiz (aday ya da paket kimliği bozuk).")
  }

  // 1) Hedefi sunucuda yeniden çöz (istemciden gelen hedef yok sayılır).
  const hedef = await resolveCandidateVaultPlacement(stagingId)
  if (!hedef) {
    fail("Hedef kasa çözümlenemedi (178 hedef RPC'si yanıt vermedi).")
  }
  if (hedef.durum === "engelli") {
    fail(
      `Aktarım engelli: ${hedef.sebepListesi.join(" ") || "Somut gerekçe RPC'den alınamadı."}`,
    )
  }
  if (hedef.durum === "onay_bekliyor") {
    fail(
      "Nihai onay yapılmadan haftalık aktarım başlatılamaz. Önce aday kararını onaylayın.",
    )
  }
  if (!hedef.soruId || !hedef.kasaId) {
    fail("Soru ya da hedef kasa kimliği çözülemedi; aktarım yapılmadı.")
  }

  const soruId = hedef.soruId
  const kasaId = hedef.kasaId

  // 2) Alt konu: operatör seçimi yalnız 178'in seçenek listesiyle geçerli.
  let altKonuId: string | null = hedef.altKonuId
  if (secilenAltKonu) {
    if (!UUID_PATTERN.test(secilenAltKonu)) {
      fail("Seçilen alt konu kimliği geçersiz.")
    }
    if (!hedef.altKonuSecenekleri.some((s) => s.id === secilenAltKonu)) {
      fail("Seçilen alt konu adayın konu ağacında değil; aktarım yapılmadı.")
    }
    altKonuId = secilenAltKonu
  }
  if (!altKonuId) {
    fail(
      "Alt konu çözülemedi; ekrandaki alt konu listesinden seçim yapıp yeniden deneyin.",
    )
  }

  const supabase = await createClient()
  const rpc = supabase.rpc.bind(supabase) as unknown as GenericRpc

  // 3) 040 yayın adımı (yalnız soru pasifse; 040 kendi kapılarıyla gelir).
  if (!hedef.soruAktif) {
    const hazirlik = await rpc("check_question_activation_readiness", {
      p_question_id: soruId,
    })
    if (hazirlik.error) {
      fail(`Yayın hazırlığı okunamadı: ${rpcMessage(hazirlik.error)}`)
    }
    const r = (hazirlik.data ?? {}) as {
      can_activate?: boolean
      blocking_reasons?: Array<{ message?: string }>
    }
    if (r.can_activate !== true) {
      const sebepler = (r.blocking_reasons ?? [])
        .map((b) => b.message)
        .filter((m): m is string => typeof m === "string" && m.length > 0)
      fail(
        `Soru yayına hazır değil: ${sebepler.join(" ") || "040 hazırlık kapısı izin vermedi."}`,
      )
    }
    const activate = await rpc("activate_question_for_students", {
      p_question_id: soruId,
      p_reason: "Haftalık kasa aktarımı — aday detay paneli",
    })
    if (activate.error) {
      fail(`Soru etkinleştirilemedi: ${rpcMessage(activate.error)}`)
    }
    const aStatus = (activate.data as { status?: string } | null)?.status
    if (aStatus === undefined || aStatus === "rejected") {
      fail("Soru etkinleştirme sonucu doğrulanamadı; yerleşim yapılmadı.")
    }
  }

  // 4) 171 yerleşim yazıcısı (kapıyı kilit altında yeniden koşar,
  //    mükerrer denemede 'already' → artış 0).
  const yerlesim = await rpc("place_question_in_weekly_vault", {
    p_vault_id: kasaId,
    p_question_id: soruId,
    p_subtopic_id: altKonuId,
    p_source: "manual",
  })
  if (yerlesim.error) {
    fail(
      `Haftalık yerleşim reddedildi: ${rpcMessage(yerlesim.error)} (Kasa ${hedef.kasaKodu ?? "?"}; kaldığınız yerden butonuyla yeniden deneyebilirsiniz.)`,
    )
  }
  const sonuc = (yerlesim.data ?? {}) as {
    status?: string
    membership_id?: string
    placement_id?: string
  }
  if (sonuc.status !== "placed" && sonuc.status !== "already") {
    fail("Yerleşim sonucu beklenmedik; kasa içeriğini panelden doğrulayın.")
  }

  revalidatePath(path)
  revalidatePath(`/admin/candidate-batches/${batchId}`)
  revalidatePath("/admin/questions")
  flash(
    path,
    "ok",
    sonuc.status === "already"
      ? `Zaten yerleşik — artış yok: soru ${hedef.soruKodu ?? kisa(soruId)} → ${hedef.kasaKodu} (üyelik ${kisa(sonuc.membership_id ?? hedef.umyelikId)}, yerleşim ${kisa(sonuc.placement_id ?? hedef.yerlesimId)}).`
      : `Aktarım tamam: soru ${hedef.soruKodu ?? kisa(soruId)} → ${hedef.kasaKodu} • üyelik ${kisa(sonuc.membership_id ?? null)} • yerleşim ${kisa(sonuc.placement_id ?? null)}.`,
  )
}
