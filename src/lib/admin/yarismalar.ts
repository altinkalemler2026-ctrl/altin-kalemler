/**
 * AK-12 P8 — Yarışma yönetim paneli veri kenarı (migration 202).
 *
 * Güvenlik sözleşmesi:
 *  - Tüm erişim SECURITY DEFINER RPC'ler üzerinden (202); tablolara
 *    doğrudan select YOK — RLS öğrenci-üstü okumayı kapatır (019/081).
 *  - İzinsiz sayfa fail-closed: permission RPC hatası = erişim yok.
 *  - Ham DB satırları allowlist mapper'lardan geçer; cevap içeriği ve
 *    doğru cevap bu modüle hiçbir zaman girmez (202 sözleşmesi 5).
 */

import { createClient } from "@/lib/supabase/server"

type HasPermissionRpc = (
  functionName: "teacher_review_admin_has_permission",
  args: { p_permission_code: string },
) => Promise<{ data: boolean | null; error: { message: string } | null }>

type ListeRpc = (
  functionName: "admin_yarismalar_listesi",
  args: {
    p_status?: string | null
    p_subject_id?: string | null
    p_grade?: number | null
    p_days?: number
    p_limit?: number
    p_offset?: number
  },
) => Promise<{ data: unknown; error: { message: string } | null }>

type DetayRpc = (
  functionName: "admin_yarisma_detay",
  args: { p_competition_id: string },
) => Promise<{ data: unknown; error: { message: string } | null }>

type IptalRpc = (
  functionName: "admin_yarisma_iptal",
  args: { p_competition_id: string; p_reason?: string | null },
) => Promise<{ data: { ok?: boolean } | null; error: { message: string } | null }>

// ------------------------------------------------------------
// Türkçe etiketler (RPC'nin CHECK kümesiyle birebir)
// ------------------------------------------------------------

export const YARISMA_STATUS_VALUES = [
  "created",
  "waiting",
  "ready",
  "active",
  "completed",
  "cancelled",
  "abandoned",
  "disputed",
] as const

export type YarismaStatus = (typeof YARISMA_STATUS_VALUES)[number]

export const YARISMA_STATUS_LABELS: Record<YarismaStatus, string> = {
  created: "Oluşturuldu",
  waiting: "Eşleşme bekliyor",
  ready: "Hazır",
  active: "Oynanıyor",
  completed: "Tamamlandı",
  cancelled: "İptal edildi",
  abandoned: "Yarıda kaldı",
  disputed: "İtirazlı",
}

export const YARISMA_PLAYER_STATUS_LABELS: Record<string, string> = {
  joined: "Katıldı",
  ready: "Hazır",
  active: "Oynuyor",
  finished: "Bitirdi",
  disconnected: "Bağlantı koptu",
  forfeited: "Çekildi",
}

/** İptal edilebilir durumlar — 202 RPC sözleşmesiyle birebir. */
export const YARISMA_CANCELLABLE_STATUSES: readonly YarismaStatus[] = [
  "created",
  "waiting",
  "ready",
]

export const YARISMA_MESSAGES = {
  title: "Yarışmalar",
  subtitle:
    "Tüm yarışmaları filtreleyin, oyuncu ve soru akışını izleyin; başlamamış yarışmaları iptal edin.",
  backToAdmin: "Panele dön",
  empty: "Bu filtrelerle eşleşen yarışma bulunmadı.",
  listError: "Yarışma listesi şu anda okunamadı. Lütfen tekrar deneyin.",
  detailError: "Yarışma bilgileri şu anda okunamadı. Lütfen tekrar deneyin.",
  notFound: "Yarışma bulunamadı.",
  noPermission: "Bu sayfayı görüntülemek için yetkiniz yok.",
  filterLabel: "Filtrele",
  statusLabel: "Durum",
  allStatuses: "Tüm durumlar",
  subjectLabel: "Ders",
  allSubjects: "Tüm dersler",
  gradeLabel: "Sınıf",
  allGrades: "Tüm sınıflar",
  daysLabel: "Son",
  daysUnit: "gün",
  paginationLabel: "Sayfalama",
  prevPage: "Önceki",
  nextPage: "Sonraki",
  cancelHeading: "Yarışmayı İptal Et",
  cancelHint:
    "Yalnızca başlamamış yarışmalar iptal edilebilir. İşlem denetim kaydına yazılır ve geri alınamaz.",
  cancelReasonLabel: "Gerekçe (isteğe bağlı)",
  cancelConfirmLabel: "İptal Et",
  cancelSuccess: "Yarışma iptal edildi.",
  cancelNotCancellable:
    "Bu yarışma artık iptal edilebilir durumda değil (başlamış olabilir). Sayfayı yenileyip tekrar deneyin.",
  cancelError: "İptal işlemi şu anda yapılamadı. Lütfen tekrar deneyin.",
  cancelIdInvalid: "Yarışma kimliği geçersiz.",
  playersTitle: "Oyuncular",
  questionsTitle: "Soru Akışı",
  disconnectsTitle: "Bağlantı Kopmaları",
  none: "Kayıt yok",
  totalLabel: "toplam",
} as const

// ------------------------------------------------------------
// DTO'lar
// ------------------------------------------------------------

export type YarismaSatiri = {
  id: string
  code: string
  type: string
  gradeLevel: number | null
  subjectId: string | null
  subjectName: string | null
  status: string
  questionCount: number | null
  currentQuestionOrder: number | null
  winnerUserId: string | null
  startedAt: string | null
  completedAt: string | null
  createdAt: string | null
  playerCount: number
}

export type YarismaListesi = {
  rows: YarismaSatiri[]
  total: number
}

export type YarismaOyuncusu = {
  playerSlot: number | null
  userId: string
  status: string
  totalPoints: number
  correctCount: number
  wrongCount: number
  passCount: number
  timeoutCount: number
  joinedAt: string | null
  readyAt: string | null
  finishedAt: string | null
}

export type YarismaSorusu = {
  id: string
  order: number | null
  questionId: string
  difficulty: string | null
  sentAt: string | null
  deadlineAt: string | null
  answerCount: number
}

export type YarismaDetay = {
  id: string
  code: string
  type: string
  gradeLevel: number | null
  subjectName: string | null
  status: string
  questionCount: number | null
  currentQuestionOrder: number | null
  winnerUserId: string | null
  serverStartedAt: string | null
  serverCompletedAt: string | null
  createdAt: string | null
  canCancel: boolean
  players: YarismaOyuncusu[]
  questions: YarismaSorusu[]
  disconnectCount: number
}

/**
 * Flash hata anahtarları — URL'de ham mesaj değil sabit anahtar taşınır
 * (bilinmeyen anahtar null döner; mesaj asla kullanıcı girdisinden gelmez).
 */
export const YARISMA_ERROR_KEYS = {
  noPermission: "izin",
  idInvalid: "kimlik",
  notCancellable: "durum",
  cancelError: "iptal",
} as const

export function getYarismaErrorMessage(key: string | undefined): string | null {
  switch (key) {
    case YARISMA_ERROR_KEYS.noPermission:
      return YARISMA_MESSAGES.noPermission
    case YARISMA_ERROR_KEYS.idInvalid:
      return YARISMA_MESSAGES.cancelIdInvalid
    case YARISMA_ERROR_KEYS.notCancellable:
      return YARISMA_MESSAGES.cancelNotCancellable
    case YARISMA_ERROR_KEYS.cancelError:
      return YARISMA_MESSAGES.cancelError
    default:
      return null
  }
}

// ------------------------------------------------------------
// İzin kapıları (fail-closed — curriculum-teaching kalıbı)
// ------------------------------------------------------------

async function hasPermission(code: string): Promise<boolean> {
  const supabase = await createClient()
  const { data, error } = await (
    supabase.rpc.bind(supabase) as unknown as HasPermissionRpc
  )("teacher_review_admin_has_permission", { p_permission_code: code })
  return !error && data === true
}

export async function hasYarismalarPermission(): Promise<boolean> {
  return hasPermission("competitions.view")
}

export async function hasYarismaManagePermission(): Promise<boolean> {
  return hasPermission("competitions.manage")
}

// ------------------------------------------------------------
// Allowlist mapper'lar — eksik/çarpık alan null/güvenli varsayılan
// ------------------------------------------------------------

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null
}

function asRequiredString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function asCount(value: unknown): number {
  const n = asNumber(value)
  return n === null || n < 0 ? 0 : n
}

export function mapYarismaSatiri(raw: unknown): YarismaSatiri | null {
  if (typeof raw !== "object" || raw === null) return null
  const r = raw as Record<string, unknown>
  const id = asRequiredString(r.id)
  if (!id) return null

  return {
    id,
    code: asString(r.competition_code) ?? "",
    type: asString(r.competition_type) ?? "",
    gradeLevel: asNumber(r.grade_level),
    subjectId: asString(r.subject_id),
    subjectName: asString(r.subject_name),
    status: asString(r.status) ?? "",
    questionCount: asNumber(r.question_count),
    currentQuestionOrder: asNumber(r.current_question_order),
    winnerUserId: asString(r.winner_user_id),
    startedAt: asString(r.server_started_at) ?? asString(r.started_at),
    completedAt: asString(r.server_completed_at) ?? asString(r.completed_at),
    createdAt: asString(r.created_at),
    playerCount: asCount(r.player_count),
  }
}

export function mapYarismaListesi(raw: unknown): YarismaListesi {
  if (typeof raw !== "object" || raw === null) return { rows: [], total: 0 }
  const r = raw as Record<string, unknown>
  const rawRows = Array.isArray(r.rows) ? r.rows : []
  return {
    rows: rawRows
      .map(mapYarismaSatiri)
      .filter((row): row is YarismaSatiri => row !== null),
    total: asCount(r.total),
  }
}

function mapOyuncu(raw: unknown): YarismaOyuncusu | null {
  if (typeof raw !== "object" || raw === null) return null
  const r = raw as Record<string, unknown>
  const userId = asRequiredString(r.user_id)
  if (!userId) return null
  return {
    playerSlot: asNumber(r.player_slot),
    userId,
    status: asString(r.status) ?? "",
    totalPoints: asCount(r.total_points),
    correctCount: asCount(r.correct_count),
    wrongCount: asCount(r.wrong_count),
    passCount: asCount(r.pass_count),
    timeoutCount: asCount(r.timeout_count),
    joinedAt: asString(r.joined_at),
    readyAt: asString(r.ready_at),
    finishedAt: asString(r.finished_at),
  }
}

function mapSoru(raw: unknown): YarismaSorusu | null {
  if (typeof raw !== "object" || raw === null) return null
  const r = raw as Record<string, unknown>
  const id = asRequiredString(r.id)
  const questionId = asRequiredString(r.question_id)
  if (!id || !questionId) return null
  return {
    id,
    order: asNumber(r.question_order),
    questionId,
    difficulty: asString(r.difficulty),
    sentAt: asString(r.sent_at),
    deadlineAt: asString(r.deadline_at),
    answerCount: asCount(r.answer_count),
  }
}

export function mapYarismaDetay(raw: unknown): YarismaDetay | null {
  if (typeof raw !== "object" || raw === null) return null
  const r = raw as Record<string, unknown>
  const id = asRequiredString(r.id)
  if (!id) return null

  const playersRaw = Array.isArray(r.players) ? r.players : []
  const questionsRaw = Array.isArray(r.questions) ? r.questions : []
  const disconnectsRaw = Array.isArray(r.disconnects) ? r.disconnects : []

  return {
    id,
    code: asString(r.competition_code) ?? "",
    type: asString(r.competition_type) ?? "",
    gradeLevel: asNumber(r.grade_level),
    subjectName: asString(r.subject_name),
    status: asString(r.status) ?? "",
    questionCount: asNumber(r.question_count),
    currentQuestionOrder: asNumber(r.current_question_order),
    winnerUserId: asString(r.winner_user_id),
    serverStartedAt: asString(r.server_started_at),
    serverCompletedAt: asString(r.server_completed_at),
    createdAt: asString(r.created_at),
    canCancel: r.can_cancel === true,
    players: playersRaw
      .map(mapOyuncu)
      .filter((p): p is YarismaOyuncusu => p !== null),
    questions: questionsRaw
      .map(mapSoru)
      .filter((q): q is YarismaSorusu => q !== null),
    disconnectCount: disconnectsRaw.length,
  }
}

// ------------------------------------------------------------
// Veri işlevleri
// ------------------------------------------------------------

export type YarismaFiltre = {
  status?: string | null
  subjectId?: string | null
  grade?: number | null
  days?: number
  limit?: number
  offset?: number
}

export async function listYarismalar(
  filtre: YarismaFiltre
): Promise<YarismaListesi | null> {
  const supabase = await createClient()
  const rpc = supabase.rpc.bind(supabase) as unknown as ListeRpc

  const args: Parameters<ListeRpc>[1] = {}
  if (filtre.status) args.p_status = filtre.status
  if (filtre.subjectId) args.p_subject_id = filtre.subjectId
  if (filtre.grade !== null && filtre.grade !== undefined) args.p_grade = filtre.grade
  args.p_days = filtre.days ?? 14
  args.p_limit = filtre.limit ?? 50
  args.p_offset = filtre.offset ?? 0

  const { data, error } = await rpc("admin_yarismalar_listesi", args)
  if (error) return null
  return mapYarismaListesi(data)
}

export async function getYarismaDetay(id: string): Promise<YarismaDetay | null> {
  const supabase = await createClient()
  const rpc = supabase.rpc.bind(supabase) as unknown as DetayRpc

  const { data, error } = await rpc("admin_yarisma_detay", { p_competition_id: id })
  if (error) return null
  return mapYarismaDetay(data)
}

/** Ders filtresi seçeneği — admin istemcisi subjects RLS'i üzerinden (087). */
export async function listYarismaDersleri(): Promise<
  Array<{ id: string; name: string }>
> {
  const supabase = await createClient()
  const { data } = await supabase
    .from("subjects")
    .select("id,name")
    .eq("is_active", true)
    .order("name")
  if (!Array.isArray(data)) return []
  return data
    .filter(
      (row): row is { id: string; name: string } =>
        typeof row.id === "string" && typeof row.name === "string"
    )
    .map((row) => ({ id: row.id, name: row.name }))
}

// ------------------------------------------------------------
// İptal (yalnız action üzerinden çağrılır)
// ------------------------------------------------------------

export type IptalSonucu =
  | { ok: true }
  | { ok: false; reason: "not_cancellable" | "error" }

export async function iptalYarisma(
  competitionId: string,
  reason: string | null
): Promise<IptalSonucu> {
  const supabase = await createClient()
  const rpc = supabase.rpc.bind(supabase) as unknown as IptalRpc

  const { data, error } = await rpc("admin_yarisma_iptal", {
    p_competition_id: competitionId,
    p_reason: reason,
  })

  if (error) {
    // Ham DB mesajı kullanıcıya sızmaz; bilinen durum ayrıştırılır.
    if (error.message.includes("Yalnızca")) {
      return { ok: false, reason: "not_cancellable" }
    }
    return { ok: false, reason: "error" }
  }
  if (data?.ok !== true) return { ok: false, reason: "error" }
  return { ok: true }
}
