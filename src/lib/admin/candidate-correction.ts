/**
 * 173 — Aday düzeyi düzeltme isteği: saf yardımcıları (sunucu bileşenleri
 * ve server action ortak kullanır).
 *
 * Sözleşme:
 * - `recorded` durumu TAM OLARAK şu mesajla gösterilir:
 *   "Düzeltme isteği kaydedildi · CEO engeli nedeniyle öğretmene henüz
 *   gönderilmedi" (operatör gereksinimi, QA 2026-12-03).
 * - Gerçek görev kimliği YALNIZ `dispatched`/`answered` satırlarında ve
 *   yalnız `ceo_dispatch_ref.task_id` / `teacher_response.task_id`
 *   alanlarından gelir — asla sentetik üretilmez.
 * - Öğretmen yanıtı YALNIZ `teacher_response` alanından okunur; karar
 *   geçmişindeki operatör notlarıyla karışmaz. Kabul kararı operatördedir.
 */

export type CorrectionStatus =
  | "recorded"
  | "dispatched"
  | "answered"
  | "accepted"
  | "closed_duplicate"

const CORRECTION_STATUSES = new Set<string>([
  "recorded",
  "dispatched",
  "answered",
  "accepted",
  "closed_duplicate",
])

export interface TeacherResponseView {
  originalPhrase: string
  proposedPhrase: string
  teacherNote: string
  taskId: string
  answeredBy: string
  source: string
  answeredAt: string
}

export interface CorrectionRequestView {
  id: string
  status: CorrectionStatus
  note: string
  contentVersion: string | null
  createdAt: string | null
  ceoCardTaskId: string | null
  ceoDispatchTaskId: string | null
  ceoDispatchTaskKey: string | null
  ceoReason: string | null
  teacherResponse: TeacherResponseView | null
  acceptedAt: string | null
  acceptedBy: string | null
  appliedContentVersion: string | null
  appliedOriginalPhrase: string | null
  appliedProposedPhrase: string | null
  closedAt: string | null
  closedReason: string | null
}

/** Ham satır (snake_case) → görünüm. Bilinmeyen status null döner. */
export function mapCorrectionRow(row: Record<string, unknown>): CorrectionRequestView | null {
  const status = row["status"]
  if (typeof status !== "string" || !CORRECTION_STATUSES.has(status)) {
    return null
  }
  const id = typeof row["id"] === "string" ? row["id"] : ""
  if (!id) return null

  const ref = asRecord(row["ceo_dispatch_ref"])
  const tr = asRecord(row["teacher_response"])

  return {
    id,
    status: status as CorrectionStatus,
    note: typeof row["note"] === "string" ? row["note"] : "",
    contentVersion: typeof row["content_version"] === "string" ? row["content_version"] : null,
    createdAt: typeof row["created_at"] === "string" ? row["created_at"] : null,
    ceoCardTaskId: typeof row["ceo_card_task_id"] === "string" ? row["ceo_card_task_id"] : null,
    ceoDispatchTaskId: typeof ref?.["task_id"] === "string" ? ref["task_id"] : null,
    ceoDispatchTaskKey: typeof ref?.["task_key"] === "string" ? ref["task_key"] : null,
    ceoReason: typeof row["ceo_reason"] === "string" ? row["ceo_reason"] : null,
    teacherResponse: tr ? mapTeacherResponse(tr) : null,
    acceptedAt: asStringOrNull(row["accepted_at"]),
    acceptedBy: asStringOrNull(row["accepted_by"]),
    appliedContentVersion: asStringOrNull(row["applied_content_version"]),
    appliedOriginalPhrase: asStringOrNull(row["applied_original_phrase"]),
    appliedProposedPhrase: asStringOrNull(row["applied_proposed_phrase"]),
    closedAt: asStringOrNull(row["closed_at"]),
    closedReason: asStringOrNull(row["closed_reason"]),
  }
}

/**
 * Öğretmen yanıtı Yalnız beyaz-liste alanlardan okunur. Önerilen ifade
 * yoksa yanıt yok sayılır (eksik kayıt ekranda uydurulmaz).
 */
function mapTeacherResponse(tr: Record<string, unknown>): TeacherResponseView | null {
  const proposed = asStringOrNull(tr["proposed_phrase"])
  if (!proposed) return null
  return {
    originalPhrase: asStringOrNull(tr["original_phrase"]) ?? "",
    proposedPhrase: proposed,
    teacherNote: asStringOrNull(tr["teacher_note"]) ?? "",
    taskId: asStringOrNull(tr["task_id"]) ?? "",
    answeredBy: asStringOrNull(tr["answered_by"]) ?? "bilinmiyor",
    source: asStringOrNull(tr["source"]) ?? "ceo",
    answeredAt: asStringOrNull(tr["answered_at"]) ?? "",
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asStringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null
}

/** Duretin panel etiketi (recorded mesajı sözleşmesel olarak birebir). */
export const CORRECTION_STATUS_LABELS: Record<CorrectionStatus, string> = {
  recorded: "Düzeltme isteği kaydedildi · CEO engeli nedeniyle öğretmene henüz gönderilmedi",
  dispatched: "Öğretmene CEO kartı üzerinden gönderildi",
  answered: "Öğretmen yanıtı geldi — aşağıda gösteriliyor",
  accepted: "Düzeltme operatör tarafından kabul edildi ve çözüm gerekçesine uygulandı",
  closed_duplicate: "Mükerrer kayıt olarak kapatıldı",
}

/** Panel durum satırındaki CEO detay satırı. */
export function correctionCeoLine(v: CorrectionRequestView): string | null {
  if (
    v.status === "dispatched" ||
    v.status === "answered" ||
    v.status === "accepted"
  ) {
    if (v.ceoDispatchTaskId) {
      const key = v.ceoDispatchTaskKey?.trim()
      const task = key ? key : v.ceoDispatchTaskId
      return `CEO kartı: ${v.ceoCardTaskId ?? "-"} · Görev: ${task}`
    }
  }
  if (v.status === "recorded") {
    const reason = v.ceoReason ? ` — ${v.ceoReason}` : ""
    return `Son doğrulanan adım: CEO kartı${v.ceoCardTaskId ? ` ${v.ceoCardTaskId}` : ""} engelli${reason}`
  }
  if (v.status === "closed_duplicate") {
    return `Mükerrer kapatma gerekçesi: ${v.closedReason ?? "-"}`
  }
  return null
}

/** Kayıt RPC sonucundan flash mesajı (birebir operatör metni). */
export function correctionFlashMessage(result: {
  already?: boolean
  repeatOfSubmission?: boolean
  status?: string
  taskLabel?: string | null
}): string {
  if (result.repeatOfSubmission) {
    return "Aynı gönderim tekrarı mevcut isteğe bağlandı — yeni istek veya görev açılmadı."
  }
  if (result.already) {
    return "Bu aday için açık düzeltme isteği zaten var — ikinci istek veya görev açılmadı."
  }
  if (result.status === "dispatched" && result.taskLabel) {
    return `Düzeltme isteği CEO kartı üzerinden öğretmene gönderildi · Görev: ${result.taskLabel}`
  }
  return CORRECTION_STATUS_LABELS.recorded
}

/** Kabul RPC sonucunun panel flash metni. */
export function correctionAcceptanceFlash(result: {
  already?: boolean
  appliedContentVersion?: string | null
}): string {
  if (result.already) {
    return "Bu düzeltme daha önce kabul edilmiş — yeni yazma yapılmadı."
  }
  const version = result.appliedContentVersion
    ? ` · Yeni içerik sürümü: ${result.appliedContentVersion}`
    : ""
  return `Düzeltme kabul edildi ve çözüm gerekçesine uygulandı${version}.`
}

/** Mükerrer kapatma RPC sonucunun panel flash metni. */
export function correctionCloseFlash(result: { already?: boolean }): string {
  return result.already
    ? "Bu düzeltme isteği zaten mükerrer olarak kapalı."
    : "Düzeltme isteği mükerrer gerekçesiyle kapatıldı; ilk istek ve öğretmen yanıtı korunuyor."
}

/** RPC hata kodları → Türkçe panel mesajı. */
export const CORRECTION_ERROR_MESSAGES: Record<string, string> = {
  yetki_yetersiz: "Bu işlem için bu ekranda yetkiniz yok.",
  duzeltme_notu_cok_kisa: "Düzeltme notu en az 5 karakter olmalı. Gerekçesiz istek kaydedilmez.",
  duzeltme_notu_uzun: "Düzeltme notu en fazla 2000 karakter olabilir.",
  aday_bulunamadi: "Aday bulunamadı; istek kaydedilmedi.",
  aday_karari_kapanmis: "Bu adayın karar zinciri kapalı (reddedilmiş veya yerleşmiş); düzeltme isteği açılamaz.",
  gecersiz_yonlendirme_durumu: "Yönlendirme durumu geçersiz.",
  gorev_kimliği_zorunlu: "Gönderim için gerçek görev kimliği zorunludur.",
  duzeltme_istegi_bulunamadi: "Düzeltme isteği bulunamadı.",
  onerilen_ifade_bos_olamaz: "Önerilen ifade boş olamaz.",
  gecersiz_gonderim_anahtari: "Gönderim anahtarı geçersiz; istek kaydedilmedi.",
  duzeltme_istegi_yanitlanmadi: "Yalnız öğretmen yanıtı gelmiş istek kabul edilebilir.",
  duzeltme_istegi_kapali: "Kapalı düzeltme isteğine öğretmen yanıtı yazılamaz.",
  icerik_surumu_degisti: "İçerik sürümü değişmiş; öneri güncel metne uygulanmadı. Yeni bir düzeltme turu gerekir.",
  gerekce_alani_bulunamadi: "Çözüm gerekçesi alanı bulunamadı; öneri uygulanmadı.",
  ogretmen_gorevi_yok: "Öğretmen yanıtının görev kimliği yok; kabul izlenemez.",
  ozgun_ifade_bos_olamaz: "Öğretmenin özgün ifadesi boş; öneri uygulanmadı.",
  ozgun_ifade_bulunamadi: "Öğretmenin özgün ifadesi güncel çözüm gerekçesinde bulunamadı.",
  ozgun_ifade_tek_degil: "Özgün ifade gerekçede birden fazla kez geçiyor; güvenli uygulama için tek eşleşme gerekir.",
  onerilen_ifade_ayni: "Önerilen ifade özgün ifadeyle aynı; uygulanacak değişiklik yok.",
  icerik_surumu_degismedi: "Kabul sonrası içerik sürümü değişmedi; işlem geri alındı.",
  yanitlanmis_istek_kapatilamaz: "Öğretmen yanıtı gelmiş veya kabul edilmiş istek mükerrer olarak kapatılamaz.",
  gecersiz_kapatma_gerekcesi: "Mükerrer kapatma gerekçesi en az 5 karakter olmalı.",
  kapatma_gerekcesi_uzun: "Mükerrer kapatma gerekçesi en fazla 2000 karakter olabilir.",
}

export function correctionErrorMessage(raw: string): string {
  const code = raw.trim()
  return CORRECTION_ERROR_MESSAGES[code] ?? "Düzeltme isteği kaydedilemedi. Lütfen yeniden deneyin."
}

/**
 * CEO kartına eklenecek düzeltme görevinin başlık/açıklama metni (saf).
 * Yanıt sözleşmesi açıklamaya gömülür: öğretmen yanıtı yalnız yanıt-giriş
 * RPC'siyle döner, kabul kararı operatördedir.
 */
export function buildCorrectionCardPayload(input: {
  correctionRequestId: string
  candidateCode: string | null
  stagingQuestionId: string
  generationRequestId: string | null
  contentVersion: string | null
  note: string
}): { title: string; description: string } {
  const code = input.candidateCode ?? input.stagingQuestionId.slice(0, 8)
  const title = `Düzeltme isteği ${code} — ${input.correctionRequestId.slice(0, 8)}`
  const description = [
    "ALTIN KALEMLER — ADAY DÜZELTME İSTEĞİ (panel 173)",
    "",
    `İstek kimliği: ${input.correctionRequestId}`,
    `Aday (staging): ${input.stagingQuestionId}`,
    `Aday kodu: ${code}`,
    `Talep: ${input.generationRequestId ?? "-"}`,
    `İçerik sürümü: ${input.contentVersion ?? "-"}`,
    "",
    "OPERATÖRÜN DÜZELTME NOTU:",
    input.note,
    "",
    "GÖREV: İlgili Matematik öğretmeni adayı inceler; yanıtını",
    "admin_record_correction_teacher_response ile KAYDeder — özgün ifade,",
    "önerilen ifade ve kendi notuyla. Öneriyi kabul/ret kararı OPERATÖRDE",
    "kalan: öğretmen sorunun metnini değiştirmez, ikinci görev açmaz,",
    "adayın denetim sonuçlarına dokunmaz.",
  ].join("\n")
  return { title, description }
}
