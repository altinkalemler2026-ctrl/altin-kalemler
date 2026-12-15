/**
 * WP-07 — Kapı iş akışı hata mesajları ve uyarı metinleri.
 *
 * Kurallar (mevcut panel desenleriyle aynı):
 * - DB/RPC hata mesajı ASLA olduğu gibi kullanıcıya taşınmaz; sınıflandırılır
 *   ve tanımlı Türkçe metne eşlenir. Bilinmeyen hata genel metine düşer.
 * - Migration 168 tetiklerinin bağımsızlık reddi de tanımlı Türkçe mesaja
 *   eşlenir; ham SQLSTATE/kod panelde görünmez.
 * - Gönderim reddi hiçbir başarı görünümüne dönüştürülmez (fail-closed).
 */

import type { GateFormError } from "@/lib/admin/gate-verification"

/** Form doğrulama hatası → Türkçe metin. */
export function gateFormErrorMessage(error: GateFormError): string {
  const messages: Record<GateFormError, string> = {
    answerInvalid: "Cevap şıkkı A, B, C, D veya E seçeneklerinden biri olmalıdır.",
    confidenceInvalid: "Güven değeri 0 ile 1 arasında olmalıdır.",
    secondsInvalid: "Süre değerleri tam sayı ve 0 veya üzeri olmalıdır.",
    scoreInvalid: "Skorlar 0 ile 1 arasında olmalıdır.",
    riskLevelInvalid: "Telif risk seviyesi tanımlı listeden seçilmelidir.",
    similarityTypeInvalid: "Benzerlik türü tanımlı listeden seçilmelidir.",
    gradeInvalid: "Sınıf seviyesi 1 ile 12 arasında tam sayı olmalıdır.",
    subjectInvalid: "Kimlik alanları geçerli bir biçimde (UUID) doldurulmalıdır.",
    reviewDecisionInvalid: "İnceleme kararı tanımlı seçeneklerden biri olmalıdır.",
    typeInvalid: "Kapı türü tanımsız.",
    missingField: "Zorunlu alanlar eksik veya hatalı.",
  }
  return messages[error]
}

/**
 * RPC hata mesajını sınıflandırır. Eşleşen kod yoksa null döner; arayan
 * genel metne düşürür. Desenler migration 033–037'nin RAISE EXCEPTION
 * mesajlarından ve 168'in bağımsızlık tetiğinden gelir.
 */
export function classifyGateRpcError(
  message: string
): GateRpcErrorReason | null {
  const lower = message.toLowerCase()
  if (lower.includes("reviewer_independence_violation")) {
    return "independenceViolation"
  }
  if (lower.includes("result already exists")) return "alreadySubmitted"
  if (lower.includes("already finalized")) return "alreadyFinalized"
  if (lower.includes("must finish before")) return "orderViolation"
  if (lower.includes("run is already in progress") || lower.includes("verifying in progress")) {
    return "alreadyStarted"
  }
  if (lower.includes("permission required") || lower.includes("administration")) {
    return "forbidden"
  }
  if (lower.includes("not found")) return "runNotFound"
  if (lower.includes("already promoted") || lower.includes("already approved")) {
    return "alreadyPromoted"
  }
  if (lower.includes("consensus")) return "consensusMissing"
  return null
}

export type GateRpcErrorReason =
  | "independenceViolation"
  | "alreadySubmitted"
  | "alreadyFinalized"
  | "orderViolation"
  | "alreadyStarted"
  | "forbidden"
  | "runNotFound"
  | "alreadyPromoted"
  | "consensusMissing"

export function gateRpcErrorMessage(
  reason: GateRpcErrorReason
): string {
  const messages: Record<GateRpcErrorReason, string> = {
    independenceViolation:
      "Aynı kişi bir sorunun iki bağımsız slotunu dolduramaz. İlk geçerli gönderim korundu; ikinci slot için farklı yetkili bir inceleyici gerekir.",
    alreadySubmitted:
      "Bu çözücü/gözden geçiren için sonuç zaten kayıtlı. Yeniden gönderim gereksiz; mevcut kayıt korunmuştur.",
    alreadyFinalized:
      "Kapı zaten sonuçlanmış. Sonuçlanan kapıya yeni gönderim yapılamaz.",
    orderViolation:
      "Sıra hatası: önce birinci çözücü/gözden geçiren sonucu kaydedilmelidir.",
    alreadyStarted:
      "Kapı için çalışma zaten başlatılmış. Aynı kapıyı ikinci kez başlatmak gerekmez.",
    forbidden:
      "Bu işlem için gerekli yetkiniz yok. Gönderimler yalnızca 'ai.manage' izinli hesapla yapılabilir.",
    runNotFound:
      "Kapı çalışma kaydı bulunamadı. Kapı başlatılmamış olabilir.",
    alreadyPromoted:
      "Aday zaten onaylanmış/promote edilmiş; kapı işlemi kapatılmıştır.",
    consensusMissing:
      "İstenen uzlaşma değeri henüz hesaplanmamış. Önce bekleyen gönderimler tamamlanmalıdır.",
  }
  return messages[reason]
}

/** RPC hatasının panel flash mesajına çevirisi. */
export function mapGateRpcError(message: string): string {
  const reason = classifyGateRpcError(message)
  if (reason) return gateRpcErrorMessage(reason)
  return "Kapı işlemi tamamlanamadı. Girdileri ve kapı durumunu kontrol edin; hata sürerse kayıt sistem raporunda incelenmelidir."
}

// ---------------------------------------------------------------------------
// Panel sabit metinleri (natürlich Türkçe; ASCII Türkçesi YOK)
// ---------------------------------------------------------------------------

export const GATE_PANEL_MESSAGES = {
  panelHeading: "Doğrulama Kapıları",
  panelIntro:
    "Kapılar gerçek gönderimlerle çalışır: her adım için yetkili bir kişinin gerçek inceleme sonucunu kaydetmesi gerekir. Kapı sonucu yalnız gerçek gönderim sonrası üretilir; otomatik doldurma yoktur.",
  stepNotStarted: "Kapı henüz başlatılmadı.",
  stepSolver1Waiting: "Birinci bağımsız çözücü sonucu bekleniyor.",
  stepSolver2Waiting: "İkinci bağımsız çözücü sonucu bekleniyor.",
  stepReviewer1Waiting: "Birinci bağımsız gözden geçiren sonucu bekleniyor.",
  stepReviewer2Waiting: "İkinci bağımsız gözden geçiren sonucu bekleniyor.",
  stepHumanReviewWaiting: "Uyuşmazlık/düşük güven: insan incelemesi bekliyor.",
  stepVerified: "Kapı doğrulandı.",
  stepHumanDecided: "İnsan incelemesi tamamlandı.",
  stepRejected: "Kapı reddedildi.",
  startButton: "Kapıyı Başlat",
  startHint:
    "Başlatma yalnız çalışma kaydı açar; tek başına doğrulama sayılmaz. Çalışma bağımsız gönderimlerle ilerler.",
  independenceWarning:
    "Bağımsızlık şartı: çözücü/gözden geçiren sonuçları birbirinden bağımsız gerçek incelemelerden gelmelidir. Aynı kişi bir sorunun iki bağımsız slotunu dolduramaz. Aynı sonucu iki farklı inceleme olarak kaydetmek kapı atlamasıdır ve yasaktır. İkinci gönderici, birincinin sonucunu görmemelidir.",
  submitButton: "Gönderimi Kaydet",
  reviewButton: "İnceleme Kararını Kaydet",
  evaluateButton: "Hazırlığı Değerlendir",
  evaluateHint:
    "Hazırlık yalnız gerçek kapı sonuçlarından hesaplanır. Kapılar tamamlanmadıysa sonuç 'not_ready' çıkar; bu bir hatayla aynı şey değildir.",
  readinessHeading: "Hazırlık Sonucu",
  readinessNotRun: "Hazırlık değerlendirmesi henüz çalıştırılmadı.",
  readinessStatus: "Durum",
  readinessScore: "Skor",
  readinessBlockers: "Engeller",
  readinessNoBlockers: "Engel yok",
  currentNeedsHeading: "Şu anda tamamlanması gereken alanlar",
  currentUserHeading: "Oturum Yetkisi",
  submitForbidden:
    "Bu oturumta 'ai.manage' izni olmadığı için gönderim yapamazsınız. İnceleme başlatma ve karar kaydetme adımları bu yetkilerle açıktır; gönderimler ai.manage izinli hesapla kaydedilmelidir.",
} as const
