/**
 * WP-10 — Toplu kapı kontrolü (bulk gate control) DTO katmanı.
 *
 * - 133 migration'ındaki toplu kontrol RPC'lerini sarar:
 *   • public.plan_bulk_gate_control(...)      → plan (salt-okunur)
 *   • public.start_bulk_gate_control(...)     → koşu + görev açma
 *   • public.get_bulk_gate_control_status(...) → ilerleme + sonuç listesi
 *   • public.set_bulk_gate_control_stop(...)  → durdur / devam et
 *   • public.retry_failed_bulk_gate_tasks(...)→ kontrollü yeniden deneme
 * - Yetki: RPC tarafı fail-closed doğrular (ai.manage VEYA questions.approve
 *   VEYA service_role). Bu modül yetkiyi genişletmez; yalnız UI gating ve
 *   DTO allowlist'i içerir.
 * - DTO allowlist: RPC jsonb çıktısından YALNIZCA izinli alanlar okunur;
 *   keyfi JSON alanı taşınmaz. Ham RPC hatası dışarı sızmaz.
 * - Plan/grup türetiminin tek doğruluk kaynağı SQL'dir; bu modül yalnız
 *   gelen veriyi güvenli biçimde haritalar ve etiketler.
 */

/** Toplu kapsama girebilen otomatikleştirilebilir kapılar. */
export const BULK_GATE_KEYS = ["answer", "curriculum", "quality"] as const
export type BulkGateKey = (typeof BULK_GATE_KEYS)[number]

/** İnsan ölçümü / dış kanıt gerektiren kapılar (toplu başlatma kapsamı dışı). */
export const BULK_HUMAN_GATE_KEYS = ["solve_time", "originality"] as const
export type BulkHumanGateKey = (typeof BULK_HUMAN_GATE_KEYS)[number]

/** Sonuç listesindeki gruplar (+ kapanmış adaylar için ayrı durum). */
export type BulkCandidateGroup =
  | "waiting"
  | "running"
  | "human_pending"
  | "needs_fix"
  | "technical_error"
  | "ready_for_approval"
  | "closed"

export const BULK_GROUP_ORDER: readonly BulkCandidateGroup[] = [
  "waiting",
  "running",
  "human_pending",
  "needs_fix",
  "technical_error",
  "ready_for_approval",
  "closed",
] as const

export const BULK_GROUP_LABELS: Record<BulkCandidateGroup, string> = {
  waiting: "Kontrol bekliyor",
  running: "Kontrol çalışıyor",
  human_pending: "İnsan incelemesi/ölçümü bekliyor",
  needs_fix: "Düzeltme veya uyuşmazlık var",
  technical_error: "Teknik hata nedeniyle tamamlanamadı",
  ready_for_approval: "Tüm zorunlu koşulları sağladı, nihai insan onayı bekliyor",
  closed: "Kararı kapanmış adaylar",
}

export const BULK_GROUP_DESCRIPTIONS: Record<BulkCandidateGroup, string> = {
  waiting:
    "Otomatikleştirilebilir kapı kontrolü eksik adaylar. Toplu başlatma bu gruptaki adaylara uygulanabilir.",
  running: "Şu anda çalışan toplu görevler. Durdurma yeni iş alımını keser, çalışan yazma sürer.",
  human_pending:
    "İnsan kararı, gerçek süre ölçümü veya dış kanıt gerektiren adaylar. Model çağrısıyla kapatılamaz.",
  needs_fix:
    "Kapı sonucu uyuşmazlık veya düzeltme gerektiriyor (örn. müfredat uyuşmazlığı, düşük güven, ret).",
  technical_error:
    "Teknik hata nedeniyle tamamlanamayan adaylar. Kontrollü yeniden deneme en fazla 3 kez yapılabilir.",
  ready_for_approval:
    "Zorunlu koşulların tamamı sağlandı; nihai insan onayı bekliyor. Onay, promotion ve öğrenciye yayın farklı etkilerdir.",
  closed: "Ret veya promotion ile kapanmış adaylar. Yeniden kontrol başlatılmaz.",
}

export const BULK_GATE_LABELS: Record<string, string> = {
  answer: "Cevap doğrulama",
  curriculum: "Müfredat uyumu",
  quality: "Soru kalitesi",
  solve_time: "Süre doğrulama",
  originality: "Özgünlük",
}

export const BULK_GATE_ROLE_LABELS: Record<string, string> = {
  solver_1: "1. çözücü",
  solver_2: "2. çözücü",
  reviewer_1: "1. gözden geçiren",
  reviewer_2: "2. gözden geçiren",
}

/** Kapı durum kodları → Türkçe etiket (panelde ham kod değil, okunur metin). */
export const BULK_GATE_STATUS_LABELS: Record<string, string> = {
  pending: "Beklemede",
  waiting_solver_1: "1. çözücü bekleniyor",
  waiting_solver_2: "2. çözücü bekleniyor",
  waiting_reviewer_1: "1. gözden geçiren bekleniyor",
  waiting_reviewer_2: "2. gözden geçiren bekleniyor",
  verified: "Doğrulandı",
  answer_mismatch: "Cevap uyuşmazlığı",
  solver_disagreement: "Çözücüler anlaşmazlığı",
  reviewer_disagreement: "Gözden geçirenler anlaşmazlığı",
  low_confidence: "Düşük güven",
  needs_human_review: "İnsan incelemesi bekliyor",
  rejected: "Reddedildi",
  grade_mismatch: "Sınıf uyuşmazlığı",
  subject_mismatch: "Ders uyuşmazlığı",
  topic_mismatch: "Konu uyuşmazlığı",
  subtopic_mismatch: "Alt konu uyuşmazlığı",
  outcome_mismatch: "Kazanım uyuşmazlığı",
  prerequisite_violation: "Ön koşul ihlali",
  language_problem: "Dil sorunu",
  scientific_problem: "Bilimsel hata",
  ambiguity_problem: "Belirsiz ifade",
  option_quality_problem: "Seçenek kalitesi sorunu",
  difficulty_mismatch: "Zorluk uyuşmazlığı",
  cognitive_mismatch: "Bilişsel düzey uyuşmazlığı",
  question_type_mismatch: "Soru tipi uyuşmazlığı",
  producer_mismatch: "Üretici tahmini uyuşmazlığı",
  outside_requested_range: "İstenen süre aralığı dışında",
  low_originality: "Düşük özgünlük",
  high_similarity: "Yüksek benzerlik",
  possible_duplicate: "Olası kopya",
  copyright_risk: "Telif riski",
  blocked: "Engellendi",
  not_ready: "Hazır değil",
  ready_for_human_review: "İnsan onayına hazır",
  human_review_required: "İnsan incelemesi gerekli",
}

/**
 * Hazırlık (readiness) engel ve uyarı kodları → Türkçe etiket.
 *
 * Bu kodlar migration 038/130 hazırlık değerlendirmesinde üretilir ve
 * `readiness.blockers` / `readiness.warnings` içine girer. Bilinmeyen kodda
 * ham kod korunur (bilgi kaybı olmaz).
 */
export const BULK_READINESS_CODE_LABELS: Record<string, string> = {
  answer_verification_not_passed: "Cevap doğrulama kapısı geçmedi",
  curriculum_fit_not_passed: "Müfredat uyumu kapısı geçmedi",
  question_quality_not_passed: "Soru kalitesi kapısı geçmedi",
  solve_time_verification_not_passed: "Süre doğrulama kapısı geçmedi",
  originality_verification_not_passed: "Özgünlük doğrulama kapısı geçmedi",
  not_commercially_cleared: "Ticari kullanım izni henüz verilmedi",
  clearance_status: "Ticari kullanım izni durumu",
  already_promoted: "Soru daha önce soru bankasına taşındı",
  staging_rejected: "Aday reddedildi",
}

/** Plan atlama nedenleri → Türkçe açıklama. */
export const BULK_SKIP_REASON_LABELS: Record<string, string> = {
  already_completed: "Kontrol zaten tamamlanmış; yeniden çalıştırılmadı.",
  human_review_required:
    "İnsan incelemesi bekliyor; model çağrısıyla yeniden çalıştırılmadı.",
  human_decided: "İnsan kararı verilmiş; yeniden çalıştırılmadı.",
  mismatch: "Kapı uyuşmazlık verdi; yeniden çalıştırılmadı.",
  rejected: "Kapı ret verdi; yeniden çalıştırılmadı.",
  terminal_candidate: "Aday kararı kapanmış (ret/promotion).",
  duplicate_pending_task:
    "Aynı kapı için bekleyen/çalışan görev var; ikinci kopya oluşturulmadı.",
  gate_not_ready: "Kapı şu an çalıştırılamaz durumda.",
  human_measurement_required:
    "Gerçek süre ölçümü / dış kanıt gerekiyor; toplu model çağrısı kapsamı dışında.",
}

export const BULK_TASK_STATUS_LABELS: Record<string, string> = {
  pending: "Beklemede",
  running: "Çalışıyor",
  completed: "Tamamlandı",
  failed: "Başarısız",
  skipped: "Atlandı",
}

export const BULK_RUN_STATUS_LABELS: Record<string, string> = {
  planned: "Planlandı",
  running: "Çalışıyor",
  stopped: "Durduruldu",
  completed: "Tamamlandı",
  failed: "Başarısız",
}

/**
 * Toplu kontrolde kullanılabilecek modeller.
 *
 * Veri kuralı gereği aday gövdesi (soru metni, seçenekler) YALNIZ ücretli
 * veya operatör sözleşmeli modele gönderilir; ücretsiz (free-tier) model
 * seçeneği burada sunulmaz.
 *
 * EVREN girdisi (AK-QV-MODEL-03B, 2026-11-05 kullanıcı kararı): operatörün
 * sözleşmeli sağlayıcısıdır; ücretsiz katman modeli DEĞİLDİR. Go aboneliği
 * etkin olana dek tek erişilebilir kapı modelidir (AK-QV-MODEL-02 kanıtı).
 */
export const BULK_MODEL_OPTIONS = [
  {
    id: "opencode-go/glm-5.3-flash",
    label: "GLM 5.3 Flash (ücretli)",
    note: "Aday gövdesi yalnız ücretli modele gönderilebilir.",
  },
  {
    id: "evren/qwen3.8-flash-next",
    label: "EVREN — operatör sözleşmeli sağlayıcı",
    note: "Aday gövdesi yalnız ücretli/sözleşmeli modele gönderilebilir.",
  },
] as const

export const BULK_DEFAULT_MODEL = BULK_MODEL_OPTIONS[0].id

export const BULK_ERROR_CODE_LABELS: Record<string, string> = {
  gate_start_failed: "Kapı çalıştırma kaydı açılamadı.",
  gate_run_missing: "Kapı çalıştırma kaydı bulunamadı.",
  max_attempts_exceeded:
    "Kontrollü deneme sınırı (3) doldu; görev engelli olarak işaretlendi.",
  content_changed:
    "İçerik plan anından sonra değişti; sonuç sessizce güncel kabul edilmedi.",
  model_call_failed: "Model çağrısı başarısız oldu.",
  invalid_reply: "Model yanıtı sözleşmeye uymadı; başarı sayılmadı.",
  submit_rejected: "Sonuç gönderimi RPC tarafından reddedildi.",
  duplicate_submit: "Mükerrer gönderim engellendi (RPC guard).",
  duplicate_pending_task:
    "Aynı (aday, kapı, rol) için bekleyen/çalışan görev zaten var; ikinci kopya oluşturulmadı.",
  lease_expiration_exhausted:
    "Görevin kira süresi doldu ve deneme hakkı bitmişti; görev başarısız kapatıldı.",
}

// ---------------------------------------------------------------------------
// DTO'lar
// ---------------------------------------------------------------------------

export interface BulkGateState {
  runId: string | null
  status: string | null
  humanDecision: string | null
  humanReviewRequired: boolean | null
  score: number | null
  model: string | null
}

export interface BulkReadinessState {
  status: string | null
  score: number | null
  blockers: string[]
  warnings: string[]
  evaluatedAt: string | null
}

export interface BulkTaskCounts {
  pending: number
  running: number
  completed: number
  failed: number
  skipped: number
}

export interface BulkCandidateRow {
  stagingQuestionId: string
  candidatePosition: number
  clientQuestionId: string | null
  stagingStatus: string | null
  gradeLevel: number | null
  subjectName: string | null
  topicName: string | null
  subtopicName: string | null
  outcomeCode: string | null
  questionText: string | null
  options: {
    A: string | null
    B: string | null
    C: string | null
    D: string | null
    E: string | null
  }
  gates: Record<string, BulkGateState>
  readiness: BulkReadinessState
  bulk: BulkTaskCounts
  group: BulkCandidateGroup
}

export interface BulkTaskRow {
  id: string
  bulkRunId: string
  stagingQuestionId: string
  candidatePosition: number
  gateKey: string
  gateRole: string
  status: string
  attemptCount: number
  gateRunId: string | null
  errorCode: string | null
  errorMessage: string | null
  createdAt: string | null
  completedAt: string | null
}

export interface BulkRunRow {
  id: string
  scope: string
  gates: string[]
  model: string
  status: string
  stopRequested: boolean
  plannedCandidateCount: number
  plannedTaskCount: number
  plannedModelCallCount: number
  costEstimateStatus: string
  costEstimateMinorUnits: number | null
  costCurrency: string | null
  createdAt: string | null
  startedAt: string | null
  stoppedAt: string | null
  /** Bu koşuya ait görev sayacı (migration 134; RPC gelmezse null). */
  runTaskCounts: BulkTaskCounts | null
}

export interface BulkPlanTask {
  stagingQuestionId: string
  candidatePosition: number
  gateKey: string
  gateRole: string
  needStart: boolean
}

export interface BulkPlanSkip {
  stagingQuestionId: string
  candidatePosition: number | null
  gateKey: string | null
  reasonCode: string
}

export interface BulkPlan {
  batchId: string
  scope: string
  groupFilter: string | null
  gates: string[]
  batchCandidateCount: number
  selectedCandidateCount: number
  tasks: BulkPlanTask[]
  skipped: BulkPlanSkip[]
  humanQueueCount: number
  plannedModelCalls: number
  costEstimateStatus: string
  costEstimateMinorUnits: number | null
  costCurrency: string | null
}

export interface BulkStatusSnapshot {
  runs: BulkRunRow[]
  tasks: BulkTaskRow[]
  taskCounts: BulkTaskCounts
  candidates: BulkCandidateRow[]
}

// ---------------------------------------------------------------------------
// Allowlist okuyucular
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null
}

function readNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function readBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const entry of value) {
    if (typeof entry === "string") out.push(entry)
    else if (isRecord(entry)) {
      const code = readString(entry.code)
      const status = readString(entry.status)
      if (code !== null) out.push(status ? `${code} (${status})` : code)
      else if (status !== null) out.push(status)
    }
  }
  return out
}

function readGateState(value: unknown): BulkGateState {
  if (!isRecord(value)) {
    return {
      runId: null,
      status: null,
      humanDecision: null,
      humanReviewRequired: null,
      score: null,
      model: null,
    }
  }
  return {
    runId: readString(value.run_id),
    status: readString(value.status),
    humanDecision: readString(value.human_decision),
    humanReviewRequired: readBoolean(value.human_review_required),
    score:
      readNumber(value.consensus_quality_score) ??
      readNumber(value.consensus_originality_score) ??
      readNumber(value.consensus_total_seconds),
    model: readString(value.solver_1_model) ?? readString(value.solver_2_model),
  }
}

function readTaskCounts(value: unknown): BulkTaskCounts {
  if (!isRecord(value)) {
    return { pending: 0, running: 0, completed: 0, failed: 0, skipped: 0 }
  }
  return {
    pending: readNumber(value.pending) ?? 0,
    running: readNumber(value.running) ?? 0,
    completed: readNumber(value.completed) ?? 0,
    failed: readNumber(value.failed) ?? 0,
    skipped: readNumber(value.skipped) ?? 0,
  }
}

function readGroup(value: unknown): BulkCandidateGroup {
  const raw = readString(value)
  return BULK_GROUP_ORDER.includes(raw as BulkCandidateGroup)
    ? (raw as BulkCandidateGroup)
    : "waiting"
}

function readOptions(value: unknown): BulkCandidateRow["options"] {
  const record = isRecord(value) ? value : {}
  return {
    A: readString(record.A),
    B: readString(record.B),
    C: readString(record.C),
    D: readString(record.D),
    E: readString(record.E),
  }
}

/** RPC çıktısındaki aday satırını güvenli DTO'ya çevirir. */
export function mapBulkCandidateRow(value: unknown): BulkCandidateRow | null {
  if (!isRecord(value)) return null
  const stagingQuestionId = readString(value.staging_question_id)
  const position = readNumber(value.candidate_position)
  if (stagingQuestionId === null || position === null) return null

  const gates: Record<string, BulkGateState> = {}
  const rawGates = isRecord(value.gates) ? value.gates : {}
  for (const key of [
    "answer",
    "curriculum",
    "quality",
    "solve_time",
    "originality",
  ]) {
    gates[key] = readGateState(rawGates[key])
  }

  const readinessRaw = isRecord(value.readiness) ? value.readiness : {}

  return {
    stagingQuestionId,
    candidatePosition: position,
    clientQuestionId: readString(value.client_question_id),
    stagingStatus: readString(value.staging_status),
    gradeLevel: readNumber(value.grade_level),
    subjectName: readString(value.subject_name),
    topicName: readString(value.topic_name),
    subtopicName: readString(value.subtopic_name),
    outcomeCode: readString(value.outcome_code),
    questionText: readString(value.question_text),
    options: readOptions(value.options),
    gates,
    readiness: {
      status: readString(readinessRaw.status),
      score: readNumber(readinessRaw.score),
      blockers: readStringArray(readinessRaw.blockers),
      warnings: readStringArray(readinessRaw.warnings),
      evaluatedAt: readString(readinessRaw.evaluated_at),
    },
    bulk: readTaskCounts(value.bulk),
    group: readGroup(value.group),
  }
}

function mapBulkRun(value: unknown): BulkRunRow | null {
  if (!isRecord(value)) return null
  const id = readString(value.id)
  if (id === null) return null
  return {
    id,
    scope: readString(value.scope) ?? "selection",
    gates: Array.isArray(value.gates)
      ? value.gates.filter((entry): entry is string => typeof entry === "string")
      : [],
    model: readString(value.model) ?? "",
    status: readString(value.status) ?? "planned",
    stopRequested: readBoolean(value.stop_requested) ?? false,
    plannedCandidateCount: readNumber(value.planned_candidate_count) ?? 0,
    plannedTaskCount: readNumber(value.planned_task_count) ?? 0,
    plannedModelCallCount: readNumber(value.planned_model_call_count) ?? 0,
    costEstimateStatus: readString(value.cost_estimate_status) ?? "unavailable",
    costEstimateMinorUnits: readNumber(value.cost_estimate_minor_units),
    costCurrency: readString(value.cost_currency),
    createdAt: readString(value.created_at),
    startedAt: readString(value.started_at),
    stoppedAt: readString(value.stopped_at),
    runTaskCounts: isRecord(value.run_task_counts)
      ? readTaskCounts(value.run_task_counts)
      : null,
  }
}

function mapBulkTask(value: unknown): BulkTaskRow | null {
  if (!isRecord(value)) return null
  const id = readString(value.id)
  const stagingQuestionId = readString(value.staging_question_id)
  const position = readNumber(value.candidate_position)
  if (id === null || stagingQuestionId === null || position === null) return null
  return {
    id,
    bulkRunId: readString(value.bulk_run_id) ?? "",
    stagingQuestionId,
    candidatePosition: position,
    gateKey: readString(value.gate_key) ?? "",
    gateRole: readString(value.gate_role) ?? "",
    status: readString(value.status) ?? "pending",
    attemptCount: readNumber(value.attempt_count) ?? 0,
    gateRunId: readString(value.gate_run_id),
    errorCode: readString(value.error_code),
    errorMessage: readString(value.error_message),
    createdAt: readString(value.created_at),
    completedAt: readString(value.completed_at),
  }
}

/** RPC durum çıktısını güvenli DTO'ya çevirir. */
export function mapBulkStatusSnapshot(value: unknown): BulkStatusSnapshot {
  const record = isRecord(value) ? value : {}
  const candidates: BulkCandidateRow[] = []
  const rawCandidates = Array.isArray(record.candidates) ? record.candidates : []
  for (const entry of rawCandidates) {
    const mapped = mapBulkCandidateRow(entry)
    if (mapped !== null) candidates.push(mapped)
  }

  const runs: BulkRunRow[] = []
  const rawRuns = Array.isArray(record.runs) ? record.runs : []
  for (const entry of rawRuns) {
    const mapped = mapBulkRun(entry)
    if (mapped !== null) runs.push(mapped)
  }

  const tasks: BulkTaskRow[] = []
  const rawTasks = Array.isArray(record.tasks) ? record.tasks : []
  for (const entry of rawTasks) {
    const mapped = mapBulkTask(entry)
    if (mapped !== null) tasks.push(mapped)
  }

  return {
    runs,
    tasks,
    taskCounts: readTaskCounts(record.task_counts),
    candidates,
  }
}

/** RPC plan çıktısını güvenli DTO'ya çevirir. */
export function mapBulkPlan(value: unknown): BulkPlan {
  const record = isRecord(value) ? value : {}
  const tasks: BulkPlanTask[] = []
  const rawTasks = Array.isArray(record.tasks) ? record.tasks : []
  for (const entry of rawTasks) {
    if (!isRecord(entry)) continue
    const stagingQuestionId = readString(entry.staging_question_id)
    const candidatePosition = readNumber(entry.candidate_position)
    const gateKey = readString(entry.gate_key)
    const gateRole = readString(entry.gate_role)
    if (
      stagingQuestionId === null ||
      candidatePosition === null ||
      gateKey === null ||
      gateRole === null
    ) {
      continue
    }
    tasks.push({
      stagingQuestionId,
      candidatePosition,
      gateKey,
      gateRole,
      needStart: readBoolean(entry.need_start) ?? false,
    })
  }

  const skipped: BulkPlanSkip[] = []
  const rawSkipped = Array.isArray(record.skipped) ? record.skipped : []
  for (const entry of rawSkipped) {
    if (!isRecord(entry)) continue
    const stagingQuestionId = readString(entry.staging_question_id)
    const reasonCode = readString(entry.reason_code)
    if (stagingQuestionId === null || reasonCode === null) continue
    skipped.push({
      stagingQuestionId,
      candidatePosition: readNumber(entry.candidate_position),
      gateKey: readString(entry.gate_key),
      reasonCode,
    })
  }

  const humanQueue = Array.isArray(record.human_queue) ? record.human_queue : []

  return {
    batchId: readString(record.batch_id) ?? "",
    scope: readString(record.scope) ?? "selection",
    groupFilter: readString(record.group_filter),
    gates: Array.isArray(record.gates)
      ? record.gates.filter((entry): entry is string => typeof entry === "string")
      : [],
    batchCandidateCount: readNumber(record.batch_candidate_count) ?? 0,
    selectedCandidateCount: readNumber(record.selected_candidate_count) ?? 0,
    tasks,
    skipped,
    humanQueueCount: humanQueue.length,
    plannedModelCalls: readNumber(record.planned_model_calls) ?? tasks.length,
    costEstimateStatus: readString(record.cost_estimate_status) ?? "unavailable",
    costEstimateMinorUnits: readNumber(record.cost_estimate_minor_units),
    costCurrency: readString(record.cost_currency),
  }
}

// ---------------------------------------------------------------------------
// Saf türetmeler (sunucu bileşeni + test aynı işlevi kullanır)
// ---------------------------------------------------------------------------

/** Adayları grup kovasına ayırır (grup sırası sabittir). */
export function groupBulkCandidates(
  rows: BulkCandidateRow[]
): Record<BulkCandidateGroup, BulkCandidateRow[]> {
  const groups = {} as Record<BulkCandidateGroup, BulkCandidateRow[]>
  for (const group of BULK_GROUP_ORDER) groups[group] = []
  for (const row of rows) groups[row.group].push(row)
  for (const group of BULK_GROUP_ORDER) {
    groups[group].sort((a, b) => a.candidatePosition - b.candidatePosition)
  }
  return groups
}

export interface BulkGateSummaryItem {
  key: string
  label: string
  status: string | null
  statusLabel: string
  humanDecision: string | null
  humanReviewRequired: boolean | null
}

/** Satır başına kapı özeti (beş kapı, insan ölçümü kapıları dâhil). */
export function bulkRowGateSummary(row: BulkCandidateRow): BulkGateSummaryItem[] {
  return [
    "answer",
    "curriculum",
    "quality",
    "solve_time",
    "originality",
  ].map((key) => {
    const gate = row.gates[key]
    return {
      key,
      label: BULK_GATE_LABELS[key] ?? key,
      status: gate.status,
      statusLabel:
        gate.status === null
          ? "Başlatılmadı"
          : (BULK_GATE_STATUS_LABELS[gate.status] ?? gate.status),
      humanDecision: gate.humanDecision,
      humanReviewRequired: gate.humanReviewRequired,
    }
  })
}

/**
 * Ham kodu Türkçeleştirir.
 *
 * Kaynak kodlar migration 038/130 hazırlık değerlendirmesinde "kod" veya
 * "kod (durum)" biçiminde üretilir. Önce kapı durumu, sonra hazırlık kodu
 * sözlüklerine bakılır; etiketi bulunamayan kodda ham kod korunur.
 */
export function bulkCodeLabel(entry: string): string {
  const open = entry.indexOf(" (")
  if (open > 0 && entry.endsWith(")")) {
    const code = entry.slice(0, open)
    const suffix = entry.slice(open + 2, -1)
    const label = BULK_GATE_STATUS_LABELS[code] ?? BULK_READINESS_CODE_LABELS[code]
    if (label === undefined) return entry
    const suffixLabel =
      BULK_GATE_STATUS_LABELS[suffix] ?? BULK_READINESS_CODE_LABELS[suffix]
    return suffixLabel === undefined
      ? `${label} (${suffix})`
      : `${label} (${suffixLabel})`
  }
  return (
    BULK_GATE_STATUS_LABELS[entry] ?? BULK_READINESS_CODE_LABELS[entry] ?? entry
  )
}

/**
 * Satırın "engel nedeni" — hangi kapı neden engel? Teknik hata, teknik
 * olmayan ret kararı olarak sunulmaz: metin kaynağı açıkça belirtilir.
 */
export function bulkRowBlockerReason(row: BulkCandidateRow): string {
  if (row.bulk.failed > 0) {
    return `${row.bulk.failed} görev teknik hata nedeniyle tamamlanamadı. Yeniden deneme en fazla 3 kez yapılabilir.`
  }
  if (row.bulk.skipped > 0) {
    return `${row.bulk.skipped} görev için deneme hakkı (3) doldu; görev engelli olarak işaretlendi. İnsan incelemesi gerekir.`
  }

  const mismatches: string[] = []
  for (const item of bulkRowGateSummary(row)) {
    const status = item.status
    if (status === null) continue
    if (
      status === "answer_mismatch" ||
      status === "solver_disagreement" ||
      status === "reviewer_disagreement" ||
      status === "rejected" ||
      status === "topic_mismatch" ||
      status === "grade_mismatch" ||
      status === "subject_mismatch" ||
      status === "subtopic_mismatch" ||
      status === "outcome_mismatch" ||
      status === "prerequisite_violation" ||
      status === "language_problem" ||
      status === "scientific_problem" ||
      status === "ambiguity_problem" ||
      status === "option_quality_problem" ||
      status === "difficulty_mismatch" ||
      status === "cognitive_mismatch" ||
      status === "question_type_mismatch" ||
      status === "producer_mismatch" ||
      status === "outside_requested_range" ||
      status === "low_originality" ||
      status === "high_similarity" ||
      status === "possible_duplicate" ||
      status === "copyright_risk" ||
      status === "blocked"
    ) {
      mismatches.push(`${item.label}: ${BULK_GATE_STATUS_LABELS[status] ?? status}`)
    }
  }
  if (mismatches.length > 0) return mismatches.join("; ")

  const pending: string[] = []
  const human: string[] = []
  for (const item of bulkRowGateSummary(row)) {
    const isHumanGate = item.key === "solve_time" || item.key === "originality"
    const status = item.status
    if (status === null) {
      if (isHumanGate) {
        human.push(`${item.label}: başlatılmadı (insan ölçümü gerekir)`)
      } else {
        pending.push(`${item.label}: başlatılmadı`)
      }
      continue
    }
    if (status === "needs_human_review" || status === "low_confidence") {
      human.push(`${item.label}: ${BULK_GATE_STATUS_LABELS[status] ?? status}`)
      continue
    }
    if (
      isHumanGate &&
      (status === "waiting_reviewer_1" || status === "waiting_reviewer_2")
    ) {
      human.push(
        `${item.label}: ${BULK_GATE_STATUS_LABELS[status] ?? status} (insan ölçümü gerekir)`
      )
    }
  }
  if (pending.length > 0) return pending.join("; ")
  if (human.length > 0) return human.join("; ")

  if (row.readiness.blockers.length > 0) {
    // Okunabilir Türkçe etiket + ham kod (tanı bölümü kaybolmaz).
    const blockers = row.readiness.blockers
      .map((code) => {
        const label = bulkCodeLabel(code)
        return label === code ? code : `${label} (${code})`
      })
      .join(", ")
    return `Hazırlık engelleri: ${blockers}`
  }
  if (row.readiness.status !== null && row.readiness.status !== "ready_for_human_review") {
    return `Hazırlık durumu: ${BULK_GATE_STATUS_LABELS[row.readiness.status] ?? row.readiness.status}`
  }
  if (row.bulk.pending > 0) {
    return `${row.bulk.pending} görev bekliyor.`
  }
  return "Zorunlu koşulların tamamı sağlandı; nihai insan onayı bekliyor."
}

/**
 * Toplu nihai onaya uygunluk — mevcut sözleşmenin approve dalını birebir
 * yansıtır: staging durumu `needs_review`, hazırlık durumu
 * `ready_for_human_review`, hazırlık skoru tam 1 ve engel yok.
 */
export function isBulkApprovalEligible(row: BulkCandidateRow): boolean {
  if (row.stagingStatus !== "needs_review") return false
  if (row.readiness.status !== "ready_for_human_review") return false
  if (row.readiness.score !== 1) return false
  if (row.readiness.blockers.length > 0) return false
  return row.group === "ready_for_approval"
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Form'dan gelen kapı seçimini güvenli listeye çevirir (beyaz liste). */
export function parseBulkGateSelection(values: string[]): BulkGateKey[] {
  const selected: BulkGateKey[] = []
  for (const value of values) {
    const key = value.trim()
    if (
      (BULK_GATE_KEYS as readonly string[]).includes(key) &&
      !selected.includes(key as BulkGateKey)
    ) {
      selected.push(key as BulkGateKey)
    }
  }
  return selected
}

/** Form'dan gelen aday kimliklerini güvenli listeye çevirir. */
export function parseBulkCandidateIds(values: string[]): string[] {
  const ids: string[] = []
  for (const value of values) {
    const id = value.trim()
    if (UUID_PATTERN.test(id) && !ids.includes(id)) ids.push(id)
  }
  return ids
}

/**
 * Maliyet notu — güvenilir tahmin yoksa açıkça belirtilir; sıfır maliyet
 * varsayılmaz.
 */
export function bulkCostNote(plan: BulkPlan): string {
  if (
    plan.costEstimateStatus === "known" ||
    plan.costEstimateStatus === "estimate"
  ) {
    const amount = plan.costEstimateMinorUnits
    if (amount !== null && plan.costCurrency !== null) {
      return `Tahmini maliyet: ${(amount / 100).toFixed(2)} ${plan.costCurrency}`
    }
  }
  return "Maliyet tahmini güvenilir değil: aşağıdaki sayı 'model isteği' değil, plan anında açılan görev sayısıdır. Her otomatik kapı 2 bağımsız inceleme gerektirir (1. ve 2. çözücü/gözden geçiren); başarısız görev en fazla 3 kez denenir; gerçek istek bütçesi görev sayısının 2 katından başlar. Tutar için sağlayıcı paneli gerekir; sıfır maliyet varsayılmaz."
}
