/**
 * WP-08 — Üretim talepleri salt-okunur listesi (sunucu tarafı).
 *
 * Veri sözleşmesi: public.list_question_generation_requests(limit)
 * — STABLE, SECURITY DEFINER, iç izin kontrolü (ai.manage VEYA
 * questions.approve). Bu modül yalnız salt-okunur okuma yapar;
 * hiçbir yazma/onay/dispatch eylemi içermez.
 */

export type UretimTalepSatiri = {
  requestId: string;
  requestStatus: string | null;
  requestedQuantity: number | null;
  generatedCount: number | null;
  producerType: string | null;
  dispatchMode: string | null;
  dispatchId: string | null;
  dispatchStatus: string | null;
  dispatchRequested: number | null;
  dispatchInserted: number | null;
  dispatchInvalid: number | null;
  dispatchDuplicate: number | null;
  aiJobId: string | null;
  aiJobStatus: string | null;
  aiJobAttempts: number | null;
  aiJobErrorCode: string | null;
  batchId: string | null;
  batchCount: number | null;
  lastErrorMessage: string | null;
  createdAt: string | null;
  updatedAt: string | null;
};

export type UretimTalepListeSonucu =
  | { ok: true; rows: UretimTalepSatiri[] }
  | { ok: false; reason: "unauthorized" | "error" };

type RpcSatir = {
  request_id: string;
  request_status: string | null;
  requested_quantity: number | null;
  generated_count: number | null;
  producer_type: string | null;
  dispatch_mode: string | null;
  dispatch_id: string | null;
  dispatch_status: string | null;
  dispatch_requested: number | null;
  dispatch_inserted: number | null;
  dispatch_invalid: number | null;
  dispatch_duplicate: number | null;
  ai_job_id: string | null;
  ai_job_status: string | null;
  ai_job_attempts: number | null;
  ai_job_error_code: string | null;
  batch_id: string | null;
  batch_count: number | null;
  last_error_message: string | null;
  created_at: string | null;
  updated_at: string | null;
};

function normalizeRow(raw: RpcSatir): UretimTalepSatiri {
  return {
    requestId: raw.request_id,
    requestStatus: raw.request_status,
    requestedQuantity: raw.requested_quantity,
    generatedCount: raw.generated_count,
    producerType: raw.producer_type,
    dispatchMode: raw.dispatch_mode,
    dispatchId: raw.dispatch_id,
    dispatchStatus: raw.dispatch_status,
    dispatchRequested: raw.dispatch_requested,
    dispatchInserted: raw.dispatch_inserted,
    dispatchInvalid: raw.dispatch_invalid,
    dispatchDuplicate: raw.dispatch_duplicate,
    aiJobId: raw.ai_job_id,
    aiJobStatus: raw.ai_job_status,
    aiJobAttempts: raw.ai_job_attempts,
    aiJobErrorCode: raw.ai_job_error_code,
    batchId: raw.batch_id,
    batchCount: raw.batch_count,
    lastErrorMessage: raw.last_error_message,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
  };
}

/**
 * Talep listesini okur. Yetkisiz oturumda fail-closed `unauthorized`
 * döner (yönlendirme kararını sayfa verir); beklenmedik hata `error`.
 */
export async function listUretimTalepleri(
  limit = 50,
): Promise<UretimTalepListeSonucu> {
  const { createClient } = await import("@/lib/supabase/server");
  const supabase = await createClient();

  const { data, error } = await supabase.rpc(
    "list_question_generation_requests",
    { p_limit: limit },
  );

  if (error) {
    const message = (error as { message?: string }).message ?? "";
    console.error(
      "[uretim-talepleri] list_question_generation_requests hatasi:",
      message,
    );
    if (
      message.includes("Admin permission required") ||
      message.includes("permission")
    ) {
      return { ok: false, reason: "unauthorized" };
    }
    return { ok: false, reason: "error" };
  }

  const rows = (Array.isArray(data) ? data : []) as RpcSatir[];
  return { ok: true, rows: rows.map(normalizeRow) };
}

/** Sunucudaki gerçek sağlayıcı durumunu döndürür (yapılandırılmamış → açık gösterilir). */
export async function getProductionStatusForUi(): Promise<{
  configured: boolean;
  message: string;
}> {
  const provider =
    process.env.AI_QUESTION_PROVIDER?.trim() ?? "";
  const apiKey =
    process.env.AI_QUESTION_PROVIDER_API_KEY?.trim() ?? "";
  const model =
    process.env.AI_QUESTION_PROVIDER_MODEL?.trim() ?? "";

  if (!provider || !apiKey || !model) {
    return {
      configured: false,
      message:
        "Gerçek üretim sağlayıcısı yapılandırılmamış. Üretim başlatma için sağlayıcı seçimi ve güvenli anahtar girişi ayrı onay gerektirir.",
    };
  }

  return { configured: true, message: "Sağlayıcı yapılandırması mevcut." };
}

/** Tek talep detayı (salt-okunur). Listeden ID ile çekilir. */
export async function getUretimTalepDetay(
  requestId: string,
): Promise<UretimTalepListeSonucu> {
  const result = await listUretimTalepleri(200);

  if (!result.ok) {
    return result;
  }

  const row = result.rows.find((r) => r.requestId === requestId);
  if (!row) {
    return { ok: false, reason: "error" };
  }

  return { ok: true, rows: [row] };
}

/**
 * 170 — Talep detay teslim verisi (aşama sayaçları + plan + CEO durumu).
 *
 * Veri sözleşmesi: public.admin_uretim_talep_detay(request_id)
 * — SECURITY DEFINER, iç izin kontrolü (ai.manage VEYA questions.approve).
 * Fonksiyon yoksa (PGRST202 — ör. ana stack) NULL; bölüm gizlenir.
 */
export type PlanSatir170 = {
  konu_adi: string | null;
  alt_konu_adi: string | null;
  alt_konu_id: string;
  zorluk: string | null;
  secilen: number | null;
};

export type TalepDetay170 = {
  talep_id: string;
  durum: string | null;
  kasa_kodu: string | null;
  istenen: number | null;
  uretilen: number | null;
  talebe_bagli_aday: number | null;
  denetimdeki_aday: number | null;
  plan_inceleme_payi: number | null;
  gorev_bekleyen: number | null;
  gorev_toplam: number | null;
  onaylanan: number | null;
  reddedilen: number | null;
  kasaya_yerlesen: number | null;
  mevcut_uyelik: number | null;
  ureatici_turu: string | null;
  dagitim_modu: string | null;
  gorevli_ogretmen: string | null;
  onaylayan: string | null;
  onay_zamani: string | null;
  ceo_task_id: string | null;
  ceo_task_state: string | null;
  ceo_task_reason: string | null;
  ceo_task_linked_at: string | null;
  plan_rows: PlanSatir170[];
  plan_notu: string | null;
  olustma: string | null;
};

export async function getUretimTalepDetay170(
  requestId: string,
): Promise<TalepDetay170 | null> {
  const { createClient } = await import("@/lib/supabase/server");
  const supabase = await createClient();

  // 169 kalıbı: taze RPC'ler üretilen tiplerde yok; dar yerel imza ile bağlanır.
  type RpcFn = (
    fn: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>;
  const rpc = (supabase.rpc as unknown as RpcFn).bind(supabase);

  const { data, error } = await rpc("admin_uretim_talep_detay", {
    p_request_id: requestId,
  });

  if (error) {
    if (error.code === "PGRST202") return null;
    console.error("[uretim-talepleri] admin_uretim_talep_detay hatası:", error.message);
    return null;
  }
  return (data as TalepDetay170 | null) ?? null;
}
