"use server"

/**
 * AK-BULK-READINESS-01 — Seçili adaylar için toplu hazırlık (readiness)
 * değerlendirmesi sunucu aksiyonu.
 *
 * TASARIM SÖZLEŞMESİ (denetim raporu EK B, zincir 3 eksik bağlantısı):
 *  1. TEK KANONİK MOTOR: Yeni bir readiness algoritması YOKTUR. Her aday için
 *     mevcut `public.evaluate_ai_question_readiness(uuid)` (migration 038)
 *     aynen çağrılır; eşikler, kapılar ve insan denetimi şartları 038'dir.
 *  2. GÜVENLİK DEVRI: 038 `private.evaluate_ai_question_readiness` içinde
 *     ai.manage / questions.approve / questions.edit kontrolü yapar ve staging
 *     satırını `FOR UPDATE` ile kilitleyip `ON CONFLICT (staging_question_id)`
 *     upsert eder → ardışık çağrılar aday bazında seri ve İDEMPOTENTtir.
 *  3. KAPSAM SUNUCUDA YENİDEN TÜRETİLİR: İstemcinin gönderdiği aday listesi
 *     güvenilmez; `get_bulk_gate_control_status` anlık görüntüsünde
 *     (aynı pakette, mevcut görünürlük kuralları içinde) bulunmayan her UUID
 *     `rejected` olur ve evaluate RPC'si o aday için HİÇ çağrılmaz.
 *  4. YAZMA KAPSAMI: Yalnız 038'in kendi readiness run yazması. Bu modül
 *     karar/onay (`review_and_promote_ai_question`), aktivasyon veya kasa
 *     fonksiyonu ÇAĞIRMAZ; `questions` ve `question_vault_memberships`
 *     yüzeylerine hiçbir yolu yoktur.
 *  5. KISMİ BAŞARI: Toplu sonuç tek `success` bayrağı DEĞİLDİR; her adayın
 *     gerçek readiness durumu, skoru ve gerekçesi ayrı döner. İnsan kapıları
 *     eksik aday `human_review_required` olarak raporlanır — otomatik başarılı
 *     sayılmaz, kapı atlanmaz.
 *  6. HATALAR: Ham DB mesajı sızmaz; `mapGateRpcError` Türkçe metni kullanılır.
 *  7. NEXT 16 KISITI: "use server" modülünde dışa yalnız async fonksiyon
 *     açılır (tip dışa aktarımı derleme-sonrası silinir, sorun değildir).
 */

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { hasCandidateBatchReadPermission } from "@/lib/admin/candidate-batches"
import {
  mapBulkStatusSnapshot,
  parseBulkCandidateIds,
} from "@/lib/admin/bulk-gate-control"
import { mapGateRpcError } from "@/lib/admin/gate-verification-errors"
import { parseBatchUuid } from "@/lib/admin/candidate-batches-errors"

/** Tek koşuda değerlendirilebilecek azami aday sayısı. */
const MAX_BULK_READINESS_CANDIDATES = 100

/** Değerlendirme yetki üçlüsü — GatePanel evaluate adımıyla birebir aynı. */
const EVALUATE_PERMISSIONS = [
  "ai.manage",
  "questions.approve",
  "questions.edit",
] as const

type GenericRpc = (
  functionName: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message: string } | null }>

export type BulkReadinessCandidateStatus =
  | "evaluated"
  | "failed"
  | "rejected"

export interface BulkReadinessCandidateResult {
  stagingQuestionId: string
  candidatePosition: number | null
  status: BulkReadinessCandidateStatus
  /** 038 çıktısından gerçek durum; RPC hatasında null. */
  readinessStatus: string | null
  /** 038 çıktı skoru (0–1); RPC hatasında null. */
  readinessScore: number | null
  /** 038 `blocking_reasons` kod özetleri (Türkçe kullanıcı metni). */
  blockers: string[]
  /** Tek satırlık Türkçe sonuç/özet mesajı. */
  message: string
}

export interface BulkReadinessResult {
  ok: boolean
  evaluatedCount: number
  failedCount: number
  rejectedCount: number
  /** Yalnız `ok` true iken anlamlı özet; aksi halde aday bazına inilmelidir. */
  readyCount: number
  results: BulkReadinessCandidateResult[]
  message: string
}

const BULK_READINESS_MESSAGES = {
  authRequired: "Bu işlemi yapmak için giriş yapmalısınız.",
  forbidden:
    "Hazırlık değerlendirmesi için yetkiniz yok. Bu işlem yalnız 'ai.manage', 'questions.approve' veya 'questions.edit' izinli hesapla yapılabilir.",
  readForbidden: "Bu panel için gerekli yetkiniz yok.",
  noSelection: "Hiçbir aday seçilmedi.",
  tooMany: `Tek seferde en fazla ${MAX_BULK_READINESS_CANDIDATES} aday değerlendirilebilir. Lütfen seçimi daraltın.`,
  generic: "İşlem şu anda tamamlanamadı. Lütfen tekrar deneyin.",
  batchMismatch: "Aday bu pakette (görünür kapsamda) bulunamadı.",
  done: (evaluated: number, ready: number) =>
    `Değerlendirme tamamlandı: ${evaluated} aday işlendi, ${ready} aday onaya hazır. Sonuçlar tek tek listelenmiştir.`,
} as const

function emptyResult(message: string): BulkReadinessResult {
  return {
    ok: false,
    evaluatedCount: 0,
    failedCount: 0,
    rejectedCount: 0,
    readyCount: 0,
    results: [],
    message,
  }
}

function readField(formData: FormData, key: string): string {
  const value = formData.get(key)
  return typeof value === "string" ? value : ""
}

function readList(formData: FormData, key: string): string[] {
  const value = formData.getAll(key)
  return value.filter((entry): entry is string => typeof entry === "string")
}

/** Tekrarları sırayı koruyarak ayıklar (deterministik iş sırası). */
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

async function hasPermission(code: string): Promise<boolean> {
  const supabase = await createClient()
  const rpc = supabase.rpc.bind(supabase) as unknown as GenericRpc
  const { data, error } = await rpc("teacher_review_admin_has_permission", {
    p_permission_code: code,
  })
  return !error && data === true
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null
}

function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

/** 038 `blocking_reasons` jsonb dizisinden Türkçe kod-özet listesi. */
function readBlockers(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const entry of value) {
    if (entry && typeof entry === "object") {
      const code = readString((entry as Record<string, unknown>).code)
      if (code) out.push(code)
    }
  }
  return out
}

/** 038 readiness durumunu kullanıcı dostu Türkçe özete çevirir. */
function readinessSummaryText(status: string | null): string {
  switch (status) {
    case "ready_for_human_review":
      return "Tüm kapılar doğrulandı; yönetici onayı bekliyor."
    case "human_review_required":
      return "Bekleyen kapı/insan denetimi var; bu bir hata değildir."
    case "blocked":
      return "Kapı sonuçları bu adayı bloke ediyor."
    case "rejected":
      return "Aday reddedilmiş durumda."
    case "already_promoted":
      return "Aday zaten onaylanmış (promote edilmiş)."
    case "not_ready":
      return "Kapılar tamamlanmamış."
    default:
      return "Değerlendirme kaydedildi."
  }
}

/**
 * Seçili adayların hazırlığını tek tek kanonik 038 motoruyla değerlendirir.
 *
 * Girdi: `batchId` + yinelenen `candidateIds` alanları (mevcut toplu UI
 * formu ile aynı girdi sözleşmesi). Çıktı: aday bazında gerekçeli sonuç.
 * Değerlendirme İDEMPOTENTTİR: aynı liste tekrar çalıştırılabilir; her
 * çalışma en güncel kapı gerçekleriyle yeni bir değerlendirme üretir ve
 * 038 run satırını upsert eder.
 */
export async function evaluateBulkReadinessAction(
  formData: FormData
): Promise<BulkReadinessResult> {
  const batchId = parseBatchUuid(readField(formData, "batchId").trim())
  if (!batchId) return emptyResult(BULK_READINESS_MESSAGES.generic)

  const rawIds = parseBulkCandidateIds(readList(formData, "candidateIds"))
  if (rawIds.length === 0) return emptyResult(BULK_READINESS_MESSAGES.noSelection)
  const candidateIds = dedupe(rawIds)
  if (candidateIds.length > MAX_BULK_READINESS_CANDIDATES) {
    return emptyResult(BULK_READINESS_MESSAGES.tooMany)
  }

  // 1) Oturum
  const supabase = await createClient()
  const { data: userData } = await supabase.auth.getUser()
  if (!userData.user) {
    return emptyResult(BULK_READINESS_MESSAGES.authRequired)
  }
  // 2) Okuma yetkisi + değerlendirme yetki üçlüsü (sunucuda yeniden doğrulanır)
  if (!(await hasCandidateBatchReadPermission())) {
    return emptyResult(BULK_READINESS_MESSAGES.readForbidden)
  }
  let permissionOk = false
  for (const code of EVALUATE_PERMISSIONS) {
    if (await hasPermission(code)) {
      permissionOk = true
      break
    }
  }
  if (!permissionOk) {
    return emptyResult(BULK_READINESS_MESSAGES.forbidden)
  }

  // 3) Kapsam sunucudan yeniden türetilir: yalnız bu paketin görünür
  //    adayları değerlendirilir; dışındaki UUID'ler rejected sayılır.
  const rpc = supabase.rpc.bind(supabase) as unknown as GenericRpc
  const { data: statusData, error: statusError } = await rpc(
    "get_bulk_gate_control_status",
    { p_batch_id: batchId }
  )
  if (statusError) return emptyResult(BULK_READINESS_MESSAGES.generic)

  const snapshot = mapBulkStatusSnapshot(statusData)
  const positionById = new Map<string, number>()
  for (const row of snapshot.candidates) {
    positionById.set(row.stagingQuestionId, row.candidatePosition)
  }

  // 4) Deterministik sıra: paket içi aday konumuna göre.
  const ordered = [...candidateIds].sort((a, b) => {
    const pa = positionById.get(a) ?? Number.MAX_SAFE_INTEGER
    const pb = positionById.get(b) ?? Number.MAX_SAFE_INTEGER
    if (pa !== pb) return pa - pb
    return a < b ? -1 : 1
  })

  // 5) Aday bazında kanonik evaluate — ardışık, hata izolasyonlu.
  const results: BulkReadinessCandidateResult[] = []
  let evaluatedCount = 0
  let failedCount = 0
  let rejectedCount = 0
  let readyCount = 0

  for (const stagingQuestionId of ordered) {
    const position = positionById.get(stagingQuestionId)
    if (position === undefined) {
      rejectedCount += 1
      results.push({
        stagingQuestionId,
        candidatePosition: null,
        status: "rejected",
        readinessStatus: null,
        readinessScore: null,
        blockers: [],
        message: BULK_READINESS_MESSAGES.batchMismatch,
      })
      continue
    }

    const { data, error } = await rpc("evaluate_ai_question_readiness", {
      p_staging_question_id: stagingQuestionId,
    })

    if (error) {
      failedCount += 1
      results.push({
        stagingQuestionId,
        candidatePosition: position,
        status: "failed",
        readinessStatus: null,
        readinessScore: null,
        blockers: [],
        message: mapGateRpcError(error.message),
      })
      continue
    }

    const obj =
      data && typeof data === "object" && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : {}
    const readinessStatus = readString(obj.readiness_status)
    const readinessScore = readNumber(obj.readiness_score)
    const blockers = readBlockers(obj.blocking_reasons ?? obj.blockers)

    evaluatedCount += 1
    if (readinessStatus === "ready_for_human_review") readyCount += 1
    results.push({
      stagingQuestionId,
      candidatePosition: position,
      status: "evaluated",
      readinessStatus,
      readinessScore,
      blockers,
      message: readinessSummaryText(readinessStatus),
    })
  }

  // 6) Yalnız admin rotaları geçersiz kılınır; öğrenci rotalarına dokunulmaz.
  revalidatePath(`/admin/candidate-batches/${batchId}/adaylar`)
  revalidatePath(`/admin/candidate-batches/${batchId}`)

  const ok =
    evaluatedCount > 0 && failedCount === 0 && rejectedCount === 0

  return {
    ok,
    evaluatedCount,
    failedCount,
    rejectedCount,
    readyCount,
    results,
    message: ok
      ? BULK_READINESS_MESSAGES.done(evaluatedCount, readyCount)
      : "Toplu değerlendirme kısmi sonuçlandı: aday bazındaki gerekçeleri inceleyin.",
  }
}
