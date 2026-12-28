"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { hasUretimPlanlayiciPermission } from "@/lib/admin/uretim-planlayici-permissions";
import { createCeoTaskForRequest, getCeoTaskLiveState } from "@/lib/admin/ceo";
import { getUretimTalepDetay170 } from "@/lib/admin/uretim-talepleri";
import { createClient } from "@/lib/supabase/server";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// 169 kalıbı: taze RPC'ler üretilen tiplerde yok; dar yerel imza ile bağlanır.
type RpcFn = (
  fn: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>;

/**
 * 170 — Mevcut yetkili onay + TEK CEO ana görevi.
 *
 * Akış: (pending_approval ise) approve_question_generation_request →
 * CEO kart create→assign→todo→wake → admin_attach_ceo_task (idempotent;
 * çift tıklama/yeniden deneme ikinci görevi BAĞLAMAZ). CEO ulaşılamazsa
 * gerçek neden metadata'ya yazılır ve detayda görünür.
 */
export async function onaylaVeCEOyaGonderAction(formData: FormData) {
  const supabase = await createClient();
  const rpc = (supabase.rpc as unknown as RpcFn).bind(supabase);
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const allowed = await hasUretimPlanlayiciPermission();
  if (!allowed) {
    throw new Error("Üretim talebi onayı için admin yetkisi gerekli.");
  }

  const requestId = String(formData.get("requestId") ?? "").trim();
  if (!UUID.test(requestId)) {
    throw new Error("Geçersiz talep kimliği.");
  }
  const teacherName =
    String(formData.get("teacherName") ?? "").trim().slice(0, 120) || null;

  const detay = await getUretimTalepDetay170(requestId);
  if (!detay) {
    throw new Error("Talep bağlamı okunamadı (170 RPC yok veya yetki yok).");
  }

  // Zaten görev varsa İKİNCİ görev açılmaz (istemci tarafı ön kontrol; asıl
  // garanti admin_attach_ceo_task RPC'sindedir).
  if (detay.ceo_task_id) {
    revalidatePath(`/admin/uretim-talepleri/${requestId}`);
    return;
  }

  // 1) Mevcut yetkili onay (yalnız pending_approval aşamasında çağrılır;
  //    approved üzerinde retry yolunda atlanır — RPC durum geçişini korur).
  if (detay.durum === "pending_approval") {
    const { error: approveError } = await rpc(
      "approve_question_generation_request",
      {
        p_request_id: requestId,
        p_dispatch_mode: "external_batch",
        p_producer_type: "external_batch",
        p_producer_config: {
          teacher_name: teacherName,
          dispatched_from: "uretim-talepleri-detay-170",
        },
        p_requested_quantity: detay.istenen,
      },
    );
    if (approveError) {
      await rpc("admin_update_ceo_task_state", {
        p_request_id: requestId,
        p_state: "onay_basarisiz",
        p_reason: `Onay RPC hatası: ${approveError.message}`,
      });
      revalidatePath(`/admin/uretim-talepleri/${requestId}`);
      return;
    }
  } else if (detay.durum !== "approved") {
    await rpc("admin_update_ceo_task_state", {
      p_request_id: requestId,
      p_state: "gorevi_kabul_etmez",
      p_reason: `Talep durumu "${detay.durum ?? "?"}" CEO görevi için uygun değil (onay bekliyor/onaylı gerekli).`,
    });
    revalidatePath(`/admin/uretim-talepleri/${requestId}`);
    return;
  }

  // 2) Tek CEO ana görevi. Kapsam satırları (Sınıf/Ders/Kazanım/Zorluk)
  // 175 salt-okunur RPC'sinden çözülür; devir sözleşmesi bu satırları ister.
  const ilkSatir = detay.plan_rows[0] ?? null;
  const kapsamRes = await rpc("admin_ceo_kapsam_bilgisi", {
    p_request_id: requestId,
  });
  const kapsam = (kapsamRes.data ?? {}) as {
    sinif?: number | null;
    ders?: string | null;
    zorluk?: string | null;
    kazanim_kodu?: string | null;
  };
  const sonuc = await createCeoTaskForRequest({
    requestId,
    vaultCode: detay.kasa_kodu ?? "?",
    gradeLevel: kapsam.sinif ?? null,
    subjectName: kapsam.ders ?? null,
    topicName: ilkSatir?.konu_adi ?? null,
    subtopicName: ilkSatir?.alt_konu_adi ?? null,
    requestedQuantity: detay.istenen ?? 0,
    teacherName,
    planVersion: null,
    difficulty: kapsam.zorluk ?? ilkSatir?.zorluk ?? null,
    outcomeCode: kapsam.kazanim_kodu ?? null,
  });

  if (!sonuc.ok) {
    await rpc("admin_update_ceo_task_state", {
      p_request_id: requestId,
      p_state: "gorev_acilamadi",
      p_reason: sonuc.reason,
    });
  } else {
    await rpc("admin_attach_ceo_task", {
      p_request_id: requestId,
      p_ceo_task_id: sonuc.taskKey ? `${sonuc.taskId}|${sonuc.taskKey}` : sonuc.taskId,
      p_state: "queued",
    });
  }
  revalidatePath(`/admin/uretim-talepleri/${requestId}`);
}

/** Bağlı CEO görevinin GERÇEK güncel durumuyla metadata'yı eşitler. */
export async function senkronizeCeoAction(formData: FormData) {
  const supabase = await createClient();
  const rpc = (supabase.rpc as unknown as RpcFn).bind(supabase);
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const allowed = await hasUretimPlanlayiciPermission();
  if (!allowed) {
    throw new Error("Senkronizasyon için admin yetkisi gerekli.");
  }

  const requestId = String(formData.get("requestId") ?? "").trim();
  if (!UUID.test(requestId)) throw new Error("Geçersiz talep kimliği.");

  const detay = await getUretimTalepDetay170(requestId);
  if (!detay?.ceo_task_id) {
    throw new Error("Bu talebe bağlı CEO görevi yok.");
  }
  const taskId = detay.ceo_task_id.split("|")[0] ?? detay.ceo_task_id;

  const live = await getCeoTaskLiveState(taskId);
  if (!live.ok) {
    await rpc("admin_update_ceo_task_state", {
      p_request_id: requestId,
      p_state: "durum_okunamadi",
      p_reason: live.reason,
    });
  } else {
    await rpc("admin_update_ceo_task_state", {
      p_request_id: requestId,
      p_state: live.status,
      p_reason: live.note,
    });
  }
  revalidatePath(`/admin/uretim-talepleri/${requestId}`);
}
