"use server"

/**
 * AK-BULK-DUZELTME-01 — Denetimde düzeltme gereken adayları mevcut düzeltme
 * kuyruğuna toplu gönderme sunucu aksiyonu.
 *
 * TASARIM SÖZLEŞMESİ (aday detayındaki 173 akışının toplu bağlantısıdır):
 *  1. TEK KANONİK YAZICI: Her aday için mevcut
 *     `admin_record_candidate_correction_request` RPC'si çağrılır; yeni bir
 *     kuyruk/tablo YOKTUR. RPC sözleşmesi gereği aday başına TEK açık istek
 *     vardır: tekrar gönderimde ikinci istek/görev açılmaz, mevcut görevden
 *     devam edilir (`already` / `repeat_of_submission`).
 *  2. CEO YÖNLENDİRME: Aday detayı akışıyla birebir — yalnız talebe bağlı
 *     CEO kartının ÇOCUĞU olarak açılır; readiness geçmezse istek `recorded`
 *     kalır ve GERÇEK gerekçe işlenir (uydurulmuş görev kimliği yazılmaz).
 *  3. GEREKÇE ZORUNLU: Gönderim notu operatör notu + aday kodu + denetim
 *     gerekçesinden kurulur; boş/çok kısa notta RPC HİÇ çağrılmaz.
 *  4. KAPSAM SUNUCUDA YENİDEN TÜRETİLİR: `get_bulk_gate_control_status`
 *     anlık görüntüsünde olmayan UUID reddedilir.
 *  5. YENİDEN DENETİM: Düzeltme kabul edildiğinde içerik sürümü değişir ve
 *     kapı sonuçları geçersizleşir; soru bu panelin "Toplu kapı kontrolü"
 *     adımıyla yeniden denetime döner (motor 105/134 sözleşmesi — bu modül
 *     kapıları kendisi açmaz).
 *  6. NEXT 16 KISITI: "use server" modülünde dışa yalnız async fonksiyon
 *     açılır (tip dışa aktarımı derleme-sonrası silinir).
 */

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { hasCandidateBatchReadPermission } from "@/lib/admin/candidate-batches"
import {
  BULK_GATE_LABELS,
  BULK_GATE_STATUS_LABELS,
  BULK_READINESS_CODE_LABELS,
  mapBulkStatusSnapshot,
  parseBulkCandidateIds,
} from "@/lib/admin/bulk-gate-control"
import {
  buildCorrectionCardPayload,
  correctionErrorMessage,
} from "@/lib/admin/candidate-correction"
import {
  checkCeoCardRoutingReadiness,
  dispatchCorrectionViaCeoCard,
} from "@/lib/admin/ceo"
import { parseBatchUuid } from "@/lib/admin/candidate-batches-errors"

/** Tek koşuda gönderilebilecek azami aday sayısı. */
const MAX_BULK_DUZELTME_CANDIDATES = 100

/** 173 akışının yetki çifti (ai.manage VEYA questions.approve). */
const DUZELTME_PERMISSIONS = ["ai.manage", "questions.approve"] as const

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SUBMISSION_KEY_PATTERN = /^[A-Za-z0-9:_-]{8,128}$/

type GenericRpc = (
  functionName: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message: string } | null }>

type RecordRpcResult = {
  ok?: boolean
  already?: boolean
  repeat_of_submission?: boolean
  request_id?: string
  status?: string
  content_version?: string | null
  note?: string
  generation_request_id?: string | null
  ceo_card_ref?: string | null
  ceo_dispatch_ref?: { task_id?: string; task_key?: string } | null
  ceo_reason?: string | null
}

export type BulkDuzeltmeSatirDurumu =
  | "gonderildi"
  | "mevcut_gorevden_devam"
  | "kayitli_beklemede"
  | "basarisiz"
  | "kapsam_disi"

export interface BulkDuzeltmeSatir {
  stagingQuestionId: string
  candidatePosition: number | null
  adayKodu: string | null
  durum: BulkDuzeltmeSatirDurumu
  /** CEO görev kimliği/etiketi; yalnız gerçek yönlendirme varsa dolar. */
  gorev: string | null
  /** Tek satırlık Türkçe sonuç/gerekçe. */
  message: string
}

export interface BulkDuzeltmeResult {
  ok: boolean
  ozet: {
    toplam: number
    gonderilen: number
    mevcut: number
    beklemede: number
    basarisiz: number
  }
  satirlar: BulkDuzeltmeSatir[]
  message: string
}

const DUZELTME_MESSAGES = {
  authRequired: "Bu işlemi yapmak için giriş yapmalısınız.",
  forbidden: correctionErrorMessage("yetki_yetersiz"),
  readForbidden: "Bu panel için gerekli yetkiniz yok.",
  noSelection: "Hiçbir aday seçilmedi.",
  noteTooShort: correctionErrorMessage("duzeltme_notu_cok_kisa"),
  invalidKey: correctionErrorMessage("gecersiz_gonderim_anahtari"),
  tooMany: `Tek seferde en fazla ${MAX_BULK_DUZELTME_CANDIDATES} aday gönderilebilir. Lütfen seçimi daraltın.`,
  generic: "İşlem şu anda tamamlanamadı. Lütfen tekrar deneyin.",
  batchMismatch: "Aday bu pakette (görünür kapsamda) bulunamadı.",
  dispatched: (label: string) =>
    `Düzeltme görevi açıldı: ${label}. Düzeltme kabul edildiğinde soru kapı kontrollerinden yeniden geçer.`,
  recorded:
    "İstek kaydedildi; CEO yönlendirmesi henüz gerçekleşmedi (engeli aday düzeltme geçmişinde görünür).",
  devam:
    "Bu aday için açık düzeltme görevi zaten var; ikinci görev açılmadı, mevcut görevden devam ediliyor.",
  done: (gonderilen: number, mevcut: number, beklemede: number) =>
    `Toplu düzeltme gönderimi: ${gonderilen} aday için görev açıldı, ${mevcut} aday mevcut görevine bağlandı, ${beklemede} aday yönlendirme bekliyor. Sonuçlar tek tek listelenmiştir.`,
} as const

function emptyResult(message: string): BulkDuzeltmeResult {
  return {
    ok: false,
    ozet: { toplam: 0, gonderilen: 0, mevcut: 0, beklemede: 0, basarisiz: 0 },
    satirlar: [],
    message,
  }
}

function readField(formData: FormData, key: string): string {
  const value = formData.get(key)
  return typeof value === "string" ? value.trim() : ""
}

function readList(formData: FormData, key: string): string[] {
  const value = formData.getAll(key)
  return value.filter((entry): entry is string => typeof entry === "string")
}

function dedupe(ids: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id)
      out.push(id)
    }
  }
  return out
}

/** Aday bazında deterministik gonderim anahtarı (aynı toplu tık = aynı anahtar). */
function adayAnahtari(bulkKey: string, position: number): string {
  return `${bulkKey}-a${position}`
}

function dispatchLabel(ref: unknown): string | null {
  if (!ref || typeof ref !== "object") return null
  const o = ref as { task_id?: unknown; task_key?: unknown }
  const key = typeof o.task_key === "string" && o.task_key ? o.task_key : null
  const id = typeof o.task_id === "string" && o.task_id ? o.task_id : null
  return key ?? id
}

/**
 * Seçili adayları mevcut düzeltme kuyruğuna gönderir.
 *
 * Girdi: `batchId`, yinelenen `candidateIds`, `note` (operatör notu) ve
 * `submissionKey` (aynı form gönderiminin gecikmiş tekrârını bağlayan anahtar).
 * İDEMPOTANS: aynı `submissionKey` + aday tekrârında RPC mevcut isteğe döner;
 * ikinci görev açılmaz. Belirsiz aday yoktur: kapsam dışı UUID reddedilir.
 */
export async function bulkSendToCorrectionAction(
  formData: FormData
): Promise<BulkDuzeltmeResult> {
  const batchId = parseBatchUuid(readField(formData, "batchId"))
  if (!batchId) return emptyResult(DUZELTME_MESSAGES.generic)

  const note = readField(formData, "note")
  if (note.length < 5) return emptyResult(DUZELTME_MESSAGES.noteTooShort)

  const bulkKey = readField(formData, "submissionKey")
  if (!SUBMISSION_KEY_PATTERN.test(bulkKey)) {
    return emptyResult(DUZELTME_MESSAGES.invalidKey)
  }

  const rawIds = dedupe(parseBulkCandidateIds(readList(formData, "candidateIds")))
  if (rawIds.length === 0) return emptyResult(DUZELTME_MESSAGES.noSelection)
  if (rawIds.length > MAX_BULK_DUZELTME_CANDIDATES) {
    return emptyResult(DUZELTME_MESSAGES.tooMany)
  }

  // 1) Oturum
  const supabase = await createClient()
  const { data: userData } = await supabase.auth.getUser()
  if (!userData.user) return emptyResult(DUZELTME_MESSAGES.authRequired)

  // 2) Okuma + 173 yetki çifti (sunucuda yeniden doğrulanır)
  if (!(await hasCandidateBatchReadPermission())) {
    return emptyResult(DUZELTME_MESSAGES.readForbidden)
  }
  let permissionOk = false
  for (const code of DUZELTME_PERMISSIONS) {
    const { data, error } = await supabase.rpc(
      "teacher_review_admin_has_permission",
      { p_permission_code: code }
    )
    if (!error && data === true) {
      permissionOk = true
      break
    }
  }
  if (!permissionOk) return emptyResult(DUZELTME_MESSAGES.forbidden)

  // 3) Kapsam sunucudan yeniden türetilir.
  const rpc = supabase.rpc.bind(supabase) as unknown as GenericRpc
  const { data: statusData, error: statusError } = await rpc(
    "get_bulk_gate_control_status",
    { p_batch_id: batchId }
  )
  if (statusError) return emptyResult(DUZELTME_MESSAGES.generic)

  const snapshot = mapBulkStatusSnapshot(statusData)
  const bilgi = new Map<
    string,
    { position: number; adayKodu: string | null; gerekce: string }
  >()
  for (const row of snapshot.candidates) {
    // Denetim gerekçesi: önce readiness blocker'ı (etiketli), yoksa ilk
    // başarısız kapının etiketi; ikisi de yoksa hazırlık durumu.
    const blocker = row.readiness.blockers[0]
    const failedGate = Object.entries(row.gates).find(
      ([, gate]) => gate.status === "rejected" || gate.status === "failed"
    )
    const gerekce = blocker
      ? (BULK_READINESS_CODE_LABELS[blocker] ?? blocker)
      : failedGate
        ? `${BULK_GATE_LABELS[failedGate[0]] ?? failedGate[0]} kapısı: ${BULK_GATE_STATUS_LABELS[failedGate[1].status ?? ""] ?? failedGate[1].status}`
        : (row.readiness.status ?? "denetim sonucu")
    bilgi.set(row.stagingQuestionId, {
      position: row.candidatePosition,
      adayKodu: row.clientQuestionId,
      gerekce,
    })
  }

  // 4) Deterministik sıra: paket içi aday konumuna göre.
  const ordered = [...rawIds].sort((a, b) => {
    const pa = bilgi.get(a)?.position ?? Number.MAX_SAFE_INTEGER
    const pb = bilgi.get(b)?.position ?? Number.MAX_SAFE_INTEGER
    if (pa !== pb) return pa - pb
    return a < b ? -1 : 1
  })

  // 5) Aday bazında 173 zinciri — ardışık, hata izolasyonlu.
  const satirlar: BulkDuzeltmeSatir[] = []
  let gonderilen = 0
  let mevcut = 0
  let beklemede = 0
  let basarisiz = 0

  for (const stagingQuestionId of ordered) {
    const b = bilgi.get(stagingQuestionId)
    if (!b) {
      basarisiz += 1
      satirlar.push({
        stagingQuestionId,
        candidatePosition: null,
        adayKodu: null,
        durum: "kapsam_disi",
        gorev: null,
        message: DUZELTME_MESSAGES.batchMismatch,
      })
      continue
    }
    if (!UUID_PATTERN.test(stagingQuestionId)) {
      basarisiz += 1
      satirlar.push({
        stagingQuestionId,
        candidatePosition: b.position,
        adayKodu: b.adayKodu,
        durum: "basarisiz",
        gorev: null,
        message: DUZELTME_MESSAGES.generic,
      })
      continue
    }

    const adayNotu = `${note} · Aday kodu: ${b.adayKodu ?? `#${b.position}`} · Denetim gerekçesi: ${b.gerekce}`.slice(0, 2000)

    const { data: recorded, error: recordError } = await rpc(
      "admin_record_candidate_correction_request",
      {
        p_staging_question_id: stagingQuestionId,
        p_note: adayNotu,
        p_submission_key: adayAnahtari(bulkKey, b.position),
      }
    )
    if (recordError || !recorded) {
      basarisiz += 1
      satirlar.push({
        stagingQuestionId,
        candidatePosition: b.position,
        adayKodu: b.adayKodu,
        durum: "basarisiz",
        gorev: null,
        message: recordError
          ? correctionErrorMessage(recordError.message)
          : DUZELTME_MESSAGES.generic,
      })
      continue
    }

    const result = recorded as RecordRpcResult
    const requestId = typeof result.request_id === "string" ? result.request_id : ""
    if (!result.ok || !requestId) {
      basarisiz += 1
      satirlar.push({
        stagingQuestionId,
        candidatePosition: b.position,
        adayKodu: b.adayKodu,
        durum: "basarisiz",
        gorev: null,
        message: DUZELTME_MESSAGES.generic,
      })
      continue
    }

    // Aynı gönderimin tekrarı veya açık görev: MEVCUT görevden devam.
    // 173 sözleşmesi: aday başına TEK açık istek — ikinci görev açılmaz.
    if (
      result.already === true ||
      result.repeat_of_submission === true ||
      result.status === "dispatched" ||
      result.status === "answered"
    ) {
      mevcut += 1
      const label = dispatchLabel(result.ceo_dispatch_ref)
      satirlar.push({
        stagingQuestionId,
        candidatePosition: b.position,
        adayKodu: b.adayKodu,
        durum: "mevcut_gorevden_devam",
        gorev: typeof label === "string" ? label : null,
        message: DUZELTME_MESSAGES.devam,
      })
      continue
    }

    // CEO yönlendirme denemesi — yalnız talebe bağlı kartın çocuğu olarak
    // (aday detayı akışıyla birebir; sahte görev kimliği yazılmaz).
    const rawCardRef =
      typeof result.ceo_card_ref === "string" && result.ceo_card_ref
        ? result.ceo_card_ref
        : null
    const cardIssueId = rawCardRef ? (rawCardRef.split("|")[0] ?? null) : null

    const recordDispatch = async (
      status: "recorded" | "dispatched",
      dispatchRef: Record<string, string> | null,
      reason: string | null
    ) => {
      const { error } = await rpc("admin_update_candidate_correction_dispatch", {
        p_request_id: requestId,
        p_status: status,
        p_ceo_card_task_id: cardIssueId ?? undefined,
        p_ceo_dispatch_ref: dispatchRef ?? {},
        p_reason: reason,
      })
      return !error
    }

    if (!cardIssueId) {
      await recordDispatch(
        "recorded",
        null,
        "Bu talebe bağlı CEO kartı bulunamadı; istek panelde kayıtlı."
      )
      beklemede += 1
      satirlar.push({
        stagingQuestionId,
        candidatePosition: b.position,
        adayKodu: b.adayKodu,
        durum: "kayitli_beklemede",
        gorev: null,
        message: DUZELTME_MESSAGES.recorded,
      })
      continue
    }

    const readiness = await checkCeoCardRoutingReadiness(cardIssueId)
    if (!readiness.ready) {
      await recordDispatch("recorded", null, readiness.reason ?? "CEO durumu bilinmiyor.")
      beklemede += 1
      satirlar.push({
        stagingQuestionId,
        candidatePosition: b.position,
        adayKodu: b.adayKodu,
        durum: "kayitli_beklemede",
        gorev: null,
        message: DUZELTME_MESSAGES.recorded,
      })
      continue
    }

    const payload = buildCorrectionCardPayload({
      correctionRequestId: requestId,
      candidateCode: b.adayKodu,
      stagingQuestionId,
      generationRequestId:
        typeof result.generation_request_id === "string"
          ? result.generation_request_id
          : null,
      contentVersion:
        typeof result.content_version === "string" ? result.content_version : null,
      note: typeof result.note === "string" ? result.note : adayNotu,
    })

    const dispatched = await dispatchCorrectionViaCeoCard(
      cardIssueId,
      payload,
      `aday-duzeltme-${requestId}`
    )

    if (dispatched.ok) {
      await recordDispatch("dispatched", {
        task_id: dispatched.taskId,
        task_key: dispatched.taskKey ?? "",
        card_issue_id: cardIssueId,
      }, null)
      gonderilen += 1
      satirlar.push({
        stagingQuestionId,
        candidatePosition: b.position,
        adayKodu: b.adayKodu,
        durum: "gonderildi",
        gorev: dispatched.taskKey ?? dispatched.taskId,
        message: DUZELTME_MESSAGES.dispatched(dispatched.taskKey ?? dispatched.taskId),
      })
      continue
    }

    await recordDispatch("recorded", null, dispatched.reason)
    beklemede += 1
    satirlar.push({
      stagingQuestionId,
      candidatePosition: b.position,
      adayKodu: b.adayKodu,
      durum: "kayitli_beklemede",
      gorev: null,
      message: DUZELTME_MESSAGES.recorded,
    })
  }

  revalidatePath(`/admin/candidate-batches/${batchId}/adaylar`)
  revalidatePath(`/admin/candidate-batches/${batchId}`)

  return {
    ok: basarisiz === 0,
    ozet: {
      toplam: ordered.length,
      gonderilen,
      mevcut,
      beklemede,
      basarisiz,
    },
    satirlar,
    message: DUZELTME_MESSAGES.done(gonderilen, mevcut, beklemede),
  }
}
