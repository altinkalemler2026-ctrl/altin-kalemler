"use client"

/**
 * WP-10 — Toplu kapı kontrol paneli (istemci bileşeni).
 *
 * İki adımlı yazma modeli:
 *   1. "Kapsamı önizle" — YAZMAZ. Yalnız planı okur ve önizleme panelini
 *      açar (aday sayısı, kapı türleri, planlanan ilk adım görevi, maliyet
 *      durumu). Sunucuda yeniden hesaplanır.
 *   2. "Onayla ve başlat" — TEK yazma noktası (`startBulkGateControlAction`).
 *      Adım 1 tamamlanmadan bu düğme render edilmez.
 *
 * Aynı desen toplu nihai onay için de geçerlidir:
 *   1. "Onaya git" — yazmaz, yalnız seçimi doğrular.
 *   2. "Onayı gerçekleştir" — `bulkApproveCandidatesAction` (mevcut karar
 *      akışı; yayın/aktivasyon yok).
 *
 * Güvenlik:
 * - Hiçbir soru varsayılan olarak seçili gelmez (seçim dizisi boş başlar).
 * - Uygunluk denetimi sunucuda yeniden yapılır; istemci bilgisi güvenilmez.
 * - Toplu başlatma toplu başarı veya insan onayı DEĞİLDİR; yalnız kapı
 *   kontrol görevlerini açar.
 */

import { useEffect, useMemo, useRef, useState } from "react"
import { useFormStatus } from "react-dom"
import {
  BULK_DEFAULT_MODEL,
  BULK_GATE_KEYS,
  BULK_GATE_LABELS,
  BULK_GROUP_LABELS,
  BULK_MODEL_OPTIONS,
  BULK_RUN_STATUS_LABELS,
  BULK_SKIP_REASON_LABELS,
  bulkCostNote,
  bulkRowBlockerReason,
  isBulkApprovalEligible,
  type BulkCandidateGroup,
  type BulkCandidateRow,
  type BulkGateKey,
  type BulkPlan,
  type BulkRunRow,
  type BulkTaskCounts,
} from "@/lib/admin/bulk-gate-control"
import {
  bulkApproveCandidatesAction,
  previewBulkGatePlanAction,
  retryFailedBulkGateTasksAction,
  setBulkGateStopAction,
  startBulkGateControlAction,
  type BulkApprovalResult,
} from "./bulk-actions"

export interface BulkControlPanelProps {
  batchId: string
  runs: BulkRunRow[]
  taskCounts: BulkTaskCounts
  candidates: BulkCandidateRow[]
}

const FILTERABLE_GROUPS: BulkCandidateGroup[] = [
  "waiting",
  "running",
  "human_pending",
  "needs_fix",
  "technical_error",
  "ready_for_approval",
]

/**
 * Toplu onay sonucu durumları → Türkçe etiket.
 *
 * Sunucu her sonuç için Türkçe `message` döndürür; bu etiket yalnız durum
 * başlığını okunur hale getirir. Bilinmeyen durumda ham kod korunur.
 */
const APPROVAL_STATUS_LABELS: Record<string, string> = {
  approved: "Onaylandı",
  failed: "Başarısız",
  skipped: "Atlandı",
}

/**
 * Maliyet tahmin durumu → Türkçe etiket.
 *
 * "unavailable" dalı ayrıca "sıfır maliyet varsayılmaz" uyarısını korur.
 */
const COST_ESTIMATE_STATUS_LABELS: Record<string, string> = {
  known: "tutar biliniyor",
  estimate: "tahmin",
  unavailable: "güvenilir tahmin yok",
}

/**
 * Next.js yönlendirme hatası mı? Yönlendirme hatası yutulmaz; yalnız
 * gerçek hatalar için Türkçe kullanıcı mesajı gösterilir.
 */
function isNextRedirectError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false
  const digest = (error as { digest?: unknown }).digest
  return typeof digest === "string" && digest.startsWith("NEXT_REDIRECT")
}

/** Tek yazma düğmesi: form gönderimi sırasında kilitlenir. */
function SubmitButton({ label, pendingLabel }: { label: string; pendingLabel: string }) {
  const status = useFormStatus()
  return (
    <button
      type="submit"
      disabled={status.pending}
      className={`inline-flex min-h-11 items-center justify-center rounded-xl px-5 py-2.5 text-sm font-semibold ${
        status.pending
          ? "cursor-wait bg-indigo-100 text-indigo-700"
          : "bg-indigo-600 text-white hover:bg-indigo-700"
      }`}
    >
      {status.pending ? pendingLabel : label}
    </button>
  )
}

export default function BulkControlPanel({
  batchId,
  runs,
  taskCounts,
  candidates,
}: BulkControlPanelProps) {
  const [groupFilter, setGroupFilter] = useState<string>("waiting")
  const [subjectFilter, setSubjectFilter] = useState<string>("")
  const [gradeFilter, setGradeFilter] = useState<string>("")
  const [gates, setGates] = useState<BulkGateKey[]>([...BULK_GATE_KEYS])
  const [model, setModel] = useState<string>(BULK_DEFAULT_MODEL)
  const [selected, setSelected] = useState<string[]>([])
  const [preview, setPreview] = useState<BulkPlan | null>(null)
  const [previewScope, setPreviewScope] = useState<"selection" | "filter">("selection")
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [approvalIds, setApprovalIds] = useState<string[]>([])
  const [approvalConfirmed, setApprovalConfirmed] = useState(false)
  const [approvalResult, setApprovalResult] = useState<BulkApprovalResult | null>(null)
  const [approvalError, setApprovalError] = useState<string | null>(null)
  const [approving, setApproving] = useState(false)
  const [starting, setStarting] = useState(false)
  const previewHeadingRef = useRef<HTMLHeadingElement>(null)
  const approvalConfirmRef = useRef<HTMLParagraphElement>(null)

  const activeRun = runs[0] ?? null

  const visibleCandidates = useMemo(() => {
    return candidates.filter((row) => {
      if (groupFilter !== "" && row.group !== groupFilter) return false
      if (subjectFilter !== "" && (row.subjectName ?? "") !== subjectFilter) return false
      if (gradeFilter !== "" && String(row.gradeLevel ?? "") !== gradeFilter) return false
      return true
    })
  }, [candidates, groupFilter, subjectFilter, gradeFilter])

  /** Ders/Sınıf seçenekleri yalnız pakette GERÇEKTEN olan değerlerden gelir. */
  const subjectOptions = useMemo(() => {
    const names = new Set<string>()
    for (const row of candidates) {
      if (row.subjectName) names.add(row.subjectName)
    }
    return [...names].sort((a, b) => a.localeCompare(b, "tr"))
  }, [candidates])

  const gradeOptions = useMemo(() => {
    const grades = new Set<number>()
    for (const row of candidates) {
      if (row.gradeLevel !== null) grades.add(row.gradeLevel)
    }
    return [...grades].sort((a, b) => a - b)
  }, [candidates])

  /** Ders/Sınıf filtresi etkin mi? Sunucu filtre kapsamı bu iki boyutu BİLMEZ. */
  const clientFilterActive = subjectFilter !== "" || gradeFilter !== ""

  /**
   * Filtre değişince gizli kalan seçimler KORUNUR (kullanıcı niyeti silinmez),
   * ancak sayaç ve uyarı gerçeği söyler: gizli seçimler de toplu kapsama girer.
   */
  const hiddenSelectedCount = useMemo(() => {
    const visibleIds = new Set(visibleCandidates.map((row) => row.stagingQuestionId))
    return selected.filter((id) => !visibleIds.has(id)).length
  }, [selected, visibleCandidates])

  const approvalCandidates = useMemo(
    () => candidates.filter((row) => isBulkApprovalEligible(row)),
    [candidates]
  )

  useEffect(() => {
    if (preview !== null) previewHeadingRef.current?.focus()
  }, [preview])

  useEffect(() => {
    if (approvalConfirmed) approvalConfirmRef.current?.focus()
  }, [approvalConfirmed])

  function toggleGate(gate: BulkGateKey) {
    setPreview(null)
    setGates((prev) =>
      prev.includes(gate) ? prev.filter((item) => item !== gate) : [...prev, gate]
    )
  }

  function toggleCandidate(id: string) {
    setPreview(null)
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    )
  }

  /** "Filtrelenenlerin tümünü seç": şu an görünen adayları seçime katar. */
  function selectAllVisible() {
    setPreview(null)
    setSelected((prev) => {
      const merged = new Set(prev)
      for (const row of visibleCandidates) merged.add(row.stagingQuestionId)
      return [...merged]
    })
  }

  function clearSelection() {
    setPreview(null)
    setSelected([])
  }

  function buildScopeFormData(scope: "selection" | "filter"): FormData {
    const formData = new FormData()
    formData.set("batchId", batchId)
    formData.set("scope", scope)
    formData.set("model", model)
    formData.set("groupFilter", scope === "filter" ? groupFilter : "")
    for (const gate of gates) formData.append("gates", gate)
    if (scope === "selection") {
      for (const id of selected) formData.append("candidateIds", id)
    }
    return formData
  }

  async function handlePreview(scope: "selection" | "filter") {
    setPreviewing(true)
    setPreviewError(null)
    try {
      const result = await previewBulkGatePlanAction(buildScopeFormData(scope))
      if (!result.ok) {
        setPreview(null)
        setPreviewError(result.message)
        return
      }
      setPreviewScope(scope)
      setPreview(result.plan)
    } catch (error) {
      // Yakalanmamış reddedilme kalmasın; ham DB mesajı sızdırılmaz.
      if (isNextRedirectError(error)) throw error
      setPreview(null)
      setPreviewError(
        "Kapsam önizlemesi şu anda alınamadı. Lütfen tekrar deneyin."
      )
    } finally {
      setPreviewing(false)
    }
  }

  async function handleStart() {
    if (preview === null || starting) return
    const formData = buildScopeFormData(previewScope)
    formData.set("confirmCalls", String(preview.plannedModelCalls))
    setStarting(true)
    setPreviewError(null)
    try {
      await startBulkGateControlAction(formData)
    } catch (error) {
      // Yönlendirme hatası yutulmaz; ham DB mesajı da sızdırılmaz.
      if (isNextRedirectError(error)) throw error
      setPreviewError(
        "Toplu kontrol şu anda başlatılamadı. Lütfen tekrar deneyin."
      )
    } finally {
      setStarting(false)
    }
  }

  async function handleApprove() {
    const formData = new FormData()
    formData.set("batchId", batchId)
    for (const id of approvalIds) formData.append("candidateIds", id)
    setApproving(true)
    setApprovalError(null)
    try {
      const result = await bulkApproveCandidatesAction(formData)
      setApprovalResult(result)
      setApprovalConfirmed(false)
      setApprovalIds([])
    } catch (error) {
      // Yönlendirme hatası yutulmaz; ham DB mesajı sızdırılmaz.
      if (isNextRedirectError(error)) throw error
      setApprovalResult(null)
      setApprovalError(
        "Toplu onay şu anda tamamlanamadı. Lütfen tekrar deneyin."
      )
    } finally {
      setApproving(false)
    }
  }

  return (
    <section className="space-y-6 rounded-xl border border-gray-200 bg-white p-4">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-gray-900">Toplu kapı kontrolü</h2>
        <p className="text-sm text-gray-700">
          Toplu başlatma, adayların eksik kapı kontrollerini başlatır. Model
          çağrısı worker tarafından gerçek modelle yapılır; toplu başlatma
          toplu başarı veya insan onayı sayılmaz. Kapı adımları bağımsızlığı
          korur (1. ve 2. çözücü / gözden geçiren ayrı çalışır). Süre ve
          özgünlük kapıları gerçek ölçüm gerektirdiği için toplu kapsamın
          dışındadır ve ayrı insan kuyruğunda gösterilir.
        </p>
      </div>

      {/* İlerleme ------------------------------------------------------ */}
      <div className="space-y-3 rounded-xl bg-gray-50 p-4">
        <h3 className="text-sm font-semibold text-gray-900">İlerleme</h3>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {(
            [
              ["Bekleyen", taskCounts.pending],
              ["Çalışan", taskCounts.running],
              ["Tamamlanan", taskCounts.completed],
              ["Başarısız", taskCounts.failed],
              ["Atlanan", taskCounts.skipped],
            ] as const
          ).map(([label, value]) => (
            <div key={label} className="rounded-lg bg-white px-3 py-2">
              <dt className="text-xs text-gray-500">{label}</dt>
              <dd className="text-lg font-semibold text-gray-900">{value}</dd>
            </div>
          ))}
        </dl>

        {activeRun && (
          <div className="space-y-2 text-sm text-gray-800">
            <p>
              <span className="font-medium">Son koşu:</span>{" "}
              {BULK_RUN_STATUS_LABELS[activeRun.status] ?? activeRun.status} ·{" "}
              {activeRun.model} ·{" "}
              {activeRun.plannedTaskCount} görev ·{" "}
              {activeRun.plannedModelCallCount} ilk adım görevi
            </p>
            {activeRun.runTaskCounts && activeRun.plannedTaskCount > 0 && (
              <p className="text-xs text-gray-600">
                Bu koşuda görev sayacı:{" "}
                {activeRun.runTaskCounts.completed} tamamlandı ·{" "}
                {activeRun.runTaskCounts.failed} başarısız ·{" "}
                {activeRun.runTaskCounts.running} çalışıyor ·{" "}
                {activeRun.runTaskCounts.pending} bekliyor ·{" "}
                {activeRun.runTaskCounts.skipped} atlandı.
              </p>
            )}
            {activeRun.plannedModelCallCount > 0 && (
              <p className="text-xs text-gray-600">
                Bu sayı model isteği DEĞİLDİR: her kapı 2 bağımsız inceleme
                gerektirir (1. + 2. çözücü/gözden geçiren), zincir adımları
                ayrı görev olarak açılır; başarısız görev en fazla 3 kez
                denenir.
              </p>
            )}
            <p className="text-xs text-gray-600">
              Maliyet:{" "}
              {activeRun.costEstimateStatus === "unavailable"
                ? "güvenilir tahmin yok (sıfır varsayılmaz); sağlayıcı panelinden tutar okunmalıdır."
                : `${COST_ESTIMATE_STATUS_LABELS[activeRun.costEstimateStatus] ?? activeRun.costEstimateStatus} (${activeRun.costCurrency ?? "-"})`}
            </p>

            <div className="flex flex-wrap gap-2">
              {activeRun.stopRequested ? (
                <form action={setBulkGateStopAction}>
                  <input type="hidden" name="batchId" value={batchId} />
                  <input type="hidden" name="bulkRunId" value={activeRun.id} />
                  <input type="hidden" name="stop" value="0" />
                  <SubmitButton label="Devam et" pendingLabel="Devam ediliyor..." />
                </form>
              ) : (
                <form action={setBulkGateStopAction}>
                  <input type="hidden" name="batchId" value={batchId} />
                  <input type="hidden" name="bulkRunId" value={activeRun.id} />
                  <input type="hidden" name="stop" value="1" />
                  <SubmitButton
                    label="Durdur"
                    pendingLabel="Durduruluyor..."
                  />
                </form>
              )}
              {taskCounts.failed > 0 && (
                <form action={retryFailedBulkGateTasksAction}>
                  <input type="hidden" name="batchId" value={batchId} />
                  <input type="hidden" name="bulkRunId" value={activeRun.id} />
                  <SubmitButton
                    label="Başarısız işleri yeniden dene"
                    pendingLabel="Kuyruğa alınıyor..."
                  />
                </form>
              )}
            </div>
            <p className="text-xs text-gray-600">
              Durdurma yeni iş alımını keser; çalışan görevlerin yazımı
              güvensiz biçimde kesilmez.
            </p>
          </div>
        )}
      </div>

      {/* Kapsam ayarları ------------------------------------------------ */}
      <fieldset className="space-y-3 rounded-xl border border-gray-200 p-4">
        <legend className="px-1 text-sm font-semibold text-gray-900">
          Kapsam ayarları
        </legend>

        <div className="space-y-1">
          <label htmlFor="bulk-model" className="block text-sm font-medium text-gray-800">
            Model
          </label>
          <select
            id="bulk-model"
            value={model}
            onChange={(event) => {
              setModel(event.target.value)
              setPreview(null)
            }}
            className="min-h-11 w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
          >
            {BULK_MODEL_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
          <p className="text-xs text-gray-600">
            {BULK_MODEL_OPTIONS[0]?.note ?? ""}
          </p>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-gray-800">
            Kapı türleri (otomatikleştirilebilir)
          </legend>
          <div className="flex flex-wrap gap-3">
            {BULK_GATE_KEYS.map((gate) => (
              <label
                key={gate}
                className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-gray-300 px-3 py-2 text-sm text-gray-800 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-indigo-600"
              >
                <input
                  type="checkbox"
                  checked={gates.includes(gate)}
                  onChange={() => toggleGate(gate)}
                  className="h-5 w-5"
                />
                {BULK_GATE_LABELS[gate]}
              </label>
            ))}
          </div>
          <p className="text-xs text-gray-600">
            Süre doğrulama ve özgünlük kapıları gerçek ölçüm/dış kanıt
            gerektirir; toplu başlatma kapsamına girmez.
          </p>
        </fieldset>

        <div className="space-y-1">
          <label
            htmlFor="bulk-group-filter"
            className="block text-sm font-medium text-gray-800"
          >
            Filtre (toplu kapsam ve seçim listesi)
          </label>
          <select
            id="bulk-group-filter"
            value={groupFilter}
            onChange={(event) => {
              setGroupFilter(event.target.value)
              setPreview(null)
            }}
            className="min-h-11 w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
          >
            <option value="">Tüm gruplar</option>
            {FILTERABLE_GROUPS.map((group) => (
              <option key={group} value={group}>
                {BULK_GROUP_LABELS[group]}
              </option>
            ))}
          </select>
          <p className="text-xs text-gray-600">
            &quot;Tüm gruplar&quot; seçildiğinde toplu kapsam bütün adayları
            kapsar; kapsam önizlemesi hangi adayların kapsama girdiğini ve
            neden yeniden çalıştırılmayacağını ayrı ayrı gösterir.
          </p>
        </div>
      </fieldset>

      {/* Aday seçimi ---------------------------------------------------- */}
      <fieldset className="space-y-2 rounded-xl border border-gray-200 p-4">
        <legend className="px-1 text-sm font-semibold text-gray-900">
          Aday seçimi ({selected.length} seçili)
        </legend>
        <p className="text-xs text-gray-600">
          Hiçbir aday varsayılan olarak seçili değildir. Seçim, yalnız
          &quot;seçilen adaylar&quot; kapsamında kullanılır.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label
              htmlFor="bulk-subject-filter"
              className="block text-sm font-medium text-gray-800"
            >
              Ders filtresi
            </label>
            <select
              id="bulk-subject-filter"
              value={subjectFilter}
              onChange={(event) => {
                setSubjectFilter(event.target.value)
                setPreview(null)
              }}
              className="min-h-11 w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
            >
              <option value="">Tüm dersler</option>
              {subjectOptions.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label
              htmlFor="bulk-grade-filter"
              className="block text-sm font-medium text-gray-800"
            >
              Sınıf filtresi
            </label>
            <select
              id="bulk-grade-filter"
              value={gradeFilter}
              onChange={(event) => {
                setGradeFilter(event.target.value)
                setPreview(null)
              }}
              className="min-h-11 w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
            >
              <option value="">Tüm sınıflar</option>
              {gradeOptions.map((grade) => (
                <option key={grade} value={String(grade)}>
                  {grade}. sınıf
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={selectAllVisible}
            disabled={visibleCandidates.length === 0}
            className="inline-flex min-h-11 items-center justify-center rounded-xl border border-indigo-600 px-4 py-2 text-sm font-semibold text-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            Filtrelenenlerin tümünü seç ({visibleCandidates.length})
          </button>
          <button
            type="button"
            onClick={clearSelection}
            disabled={selected.length === 0}
            className="inline-flex min-h-11 items-center justify-center rounded-xl border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            Seçimi temizle
          </button>
        </div>
        {clientFilterActive && (
          <p className="text-xs text-amber-800" role="status">
            Ders/sınıf filtresi etkin: &quot;Filtreye uyan tüm adayların
            kapsamını önizle&quot; düğmesi sunucu tarafında yalnız durum
            filtresini kullanır. Ders/sınıf kapsamı için önce
            &quot;Filtrelenenlerin tümünü seç&quot; ile seçim yapın ve
            &quot;Seçilen adayların kapsamını önizle&quot; düğmesini
            kullanın.
          </p>
        )}
        {hiddenSelectedCount > 0 && (
          <p className="text-xs text-amber-800" role="status">
            {hiddenSelectedCount} seçili aday bu filtrede listelenmiyor; toplu
            başlatma seçimi yine de kapsar. Kapsamı önizleyerek doğrulayın.
          </p>
        )}
        <ul className="max-h-96 space-y-1 overflow-y-auto rounded-lg bg-gray-50 p-2">
          {visibleCandidates.length === 0 ? (
            <li className="text-sm text-gray-600">Bu filtrede aday yok.</li>
          ) : (
            visibleCandidates.map((row) => (
              <li key={row.stagingQuestionId}>
                <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg bg-white px-3 py-2 text-sm text-gray-800 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-indigo-600">
                  <input
                    type="checkbox"
                    checked={selected.includes(row.stagingQuestionId)}
                    onChange={() => toggleCandidate(row.stagingQuestionId)}
                    className="mt-0.5 h-5 w-5"
                  />
                  <span>
                    <span className="font-medium">
                      #{row.candidatePosition} {row.clientQuestionId ?? ""}
                    </span>
                    <span className="block text-xs text-gray-600">
                      {row.gradeLevel !== null ? `${row.gradeLevel}. sınıf` : "Sınıf yok"}
                      {row.subjectName ? ` · ${row.subjectName}` : ""} ·{" "}
                      {BULK_GROUP_LABELS[row.group]}
                    </span>
                    <span className="block text-xs text-gray-700">
                      {bulkRowBlockerReason(row)}
                    </span>
                  </span>
                </label>
              </li>
            ))
          )}
        </ul>
      </fieldset>

      {/* Kapsam önizleme + başlatma ------------------------------------- */}
      <div className="space-y-3">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => handlePreview("selection")}
            disabled={previewing || gates.length === 0}
            className="inline-flex min-h-11 items-center justify-center rounded-xl border border-indigo-600 px-5 py-2.5 text-sm font-semibold text-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            Seçilen adayların kapsamını önizle
          </button>
          <button
            type="button"
            onClick={() => handlePreview("filter")}
            disabled={previewing || gates.length === 0}
            className="inline-flex min-h-11 items-center justify-center rounded-xl border border-indigo-600 px-5 py-2.5 text-sm font-semibold text-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            Filtreye uyan tüm adayların kapsamını önizle
          </button>
        </div>

        {previewError !== null && (
          <p
            role="alert"
            className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900"
          >
            {previewError}
          </p>
        )}

        {preview !== null && (
          <section
            aria-labelledby="bulk-preview-heading"
            className="space-y-3 rounded-xl border border-indigo-300 bg-indigo-50 p-4"
          >
            <h3
              id="bulk-preview-heading"
              ref={previewHeadingRef}
              tabIndex={-1}
              className="text-sm font-semibold text-gray-900 outline-none"
            >
              Kapsam önizlemesi
            </h3>
            <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg bg-white px-3 py-2">
                <dt className="text-xs text-gray-500">Kapsam</dt>
                <dd className="text-sm font-medium text-gray-900">
                  {previewScope === "selection" ? "Seçilen adaylar" : "Filtreye uyan tüm adaylar"}
                </dd>
              </div>
              <div className="rounded-lg bg-white px-3 py-2">
                <dt className="text-xs text-gray-500">Seçilen aday sayısı</dt>
                <dd className="text-sm font-medium text-gray-900">
                  {preview.selectedCandidateCount} / {preview.batchCandidateCount}
                </dd>
              </div>
              <div className="rounded-lg bg-white px-3 py-2">
                <dt className="text-xs text-gray-500">Kapı türleri</dt>
                <dd className="text-sm font-medium text-gray-900">
                  {preview.gates.map((gate) => BULK_GATE_LABELS[gate] ?? gate).join(", ")}
                </dd>
              </div>
              <div className="rounded-lg bg-white px-3 py-2">
                <dt className="text-xs text-gray-500">Planlanan ilk adım görevi</dt>
                <dd className="text-sm font-medium text-gray-900">
                  {preview.plannedModelCalls}
                </dd>
              </div>
            </dl>
            <p className="text-xs text-gray-700">{bulkCostNote(preview)}</p>
            {preview.skipped.length > 0 && (
              <details className="group rounded-lg bg-white p-3 text-sm text-gray-800">
                <summary className="inline-flex min-h-11 cursor-pointer items-center gap-2 font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600">
                  <span
                    aria-hidden="true"
                    className="transition-transform group-open:rotate-90"
                  >
                    ▸
                  </span>
                  Yeniden çalıştırılmayanlar ({preview.skipped.length})
                </summary>
                <ul className="mt-2 space-y-1">
                  {preview.skipped.slice(0, 50).map((skip, index) => (
                    <li key={`${skip.stagingQuestionId}-${skip.gateKey ?? "all"}-${index}`}>
                      #{skip.candidatePosition ?? "?"} ·{" "}
                      {skip.gateKey ? (BULK_GATE_LABELS[skip.gateKey] ?? skip.gateKey) : "aday"} ·{" "}
                      {BULK_SKIP_REASON_LABELS[skip.reasonCode] ?? skip.reasonCode}
                    </li>
                  ))}
                  {preview.skipped.length > 50 && (
                    <li className="text-xs text-gray-600">
                      … ve {preview.skipped.length - 50} kayıt daha var.
                    </li>
                  )}
                </ul>
              </details>
            )}
            {preview.humanQueueCount > 0 && (
              <p className="text-xs text-gray-700">
                {preview.humanQueueCount} aday için gerçek süre ölçümü veya dış
                kanıt gerekiyor; bu adaylar toplu model çağrısıyla kapatılmaz.
              </p>
            )}
            <button
              type="button"
              onClick={handleStart}
              disabled={starting}
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {starting ? "Başlatılıyor..." : "Onayla ve başlat"}
            </button>
          </section>
        )}
      </div>

      {/* Toplu nihai onay ---------------------------------------------- */}
      <section className="space-y-3 rounded-xl border border-gray-200 p-4">
        <h3 className="text-sm font-semibold text-gray-900">Toplu nihai onay</h3>
        <p className="text-sm text-gray-700">
          Yalnız sözleşmeye uygun adaylar seçilebilir ({approvalCandidates.length}{" "}
          aday uygun). Onay, soru bankasına taşıma etkisi doğurur; öğrenciye
          yayın ve aktivasyon bu adımda YAPILMAZ. Kısmi başarısızlık tüm
          başarı gibi gösterilmez.
        </p>

        {approvalCandidates.length === 0 ? (
          <p className="text-sm text-gray-600">
            Şu anda onaya uygun aday yok. Uygunluk, kapı sonuçları ve hazırlık
            değerlendirmesi tamamlanınca adaylar burada listelenir.
          </p>
        ) : (
          <>
            <ul className="max-h-72 space-y-1 overflow-y-auto rounded-lg bg-gray-50 p-2">
              {approvalCandidates.map((row) => (
                <li key={row.stagingQuestionId}>
                  <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg bg-white px-3 py-2 text-sm text-gray-800 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-indigo-600">
                    <input
                      type="checkbox"
                      checked={approvalIds.includes(row.stagingQuestionId)}
                      onChange={() => {
                        setApprovalResult(null)
                        setApprovalError(null)
                        setApprovalConfirmed(false)
                        setApprovalIds((prev) =>
                          prev.includes(row.stagingQuestionId)
                            ? prev.filter((item) => item !== row.stagingQuestionId)
                            : [...prev, row.stagingQuestionId]
                        )
                      }}
                      className="h-5 w-5"
                    />
                    <span>
                      <span className="font-medium">
                        #{row.candidatePosition} {row.clientQuestionId ?? ""}
                      </span>
                      <span className="block text-xs text-gray-600">
                        {row.gradeLevel !== null ? `${row.gradeLevel}. sınıf` : "Sınıf yok"}
                        {row.subjectName ? ` · ${row.subjectName}` : ""}
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>

            {!approvalConfirmed ? (
              <button
                type="button"
                disabled={approvalIds.length === 0}
                onClick={() => {
                  setApprovalResult(null)
                  setApprovalError(null)
                  setApprovalConfirmed(true)
                }}
                className="inline-flex min-h-11 items-center justify-center rounded-xl border border-indigo-600 px-5 py-2.5 text-sm font-semibold text-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                Onaya git ({approvalIds.length} aday)
              </button>
            ) : (
              <div className="space-y-3 rounded-xl bg-gray-50 p-4">
                <p
                  ref={approvalConfirmRef}
                  tabIndex={-1}
                  className="text-sm text-gray-800 outline-none"
                >
                  {approvalIds.length} aday onaylanacak. Bu işlem soru bankasına
                  taşır; öğrenciye yayın yapmaz.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={handleApprove}
                    disabled={approving}
                    className="inline-flex min-h-11 items-center justify-center rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {approving ? "Onaylanıyor..." : "Onayı gerçekleştir"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setApprovalConfirmed(false)}
                    className="inline-flex min-h-11 items-center justify-center rounded-xl border border-gray-300 px-5 py-2.5 text-sm font-semibold text-gray-800"
                  >
                    Vazgeç
                  </button>
                </div>
              </div>
            )}

            {approvalError !== null && (
              <p
                role="alert"
                className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900"
              >
                {approvalError}
              </p>
            )}

            {approvalResult !== null && (
              <div
                role="status"
                className="space-y-2 rounded-lg border border-gray-300 bg-white p-3 text-sm text-gray-800"
              >
                <p>
                  {approvalResult.approvedCount} aday onaylandı,{" "}
                  {approvalResult.failedCount} aday başarısız oldu.
                </p>
                <ul className="space-y-1">
                  {approvalResult.outcomes.map((outcome, index) => (
                    <li key={`${outcome.stagingQuestionId}-${index}`}>
                      #{outcome.candidatePosition || "?"} ·{" "}
                      {APPROVAL_STATUS_LABELS[outcome.status] ?? outcome.status} ·{" "}
                      {outcome.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </section>
    </section>
  )
}
