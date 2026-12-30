"use client"

/**
 * AK-BULK-DUZELTME-01 — Denetimde geçenmeyen adayları mevcut düzeltme
 * kuyruğuna toplu gönderme paneli (istemci bileşeni).
 *
 * Aday detayındaki 173 "Düzeltme iste" akışının toplu bağlantısıdır:
 * - Her aday için aynı `admin_record_candidate_correction_request` yazıcısı
 *   koşar; yeni kuyruk/tablo yoktur.
 * - Aday başına TEK açık istek: ikinci gönderim mevcut göreve döner, yeni
 *   görev açılmaz (düğme iki kez tıklansa da sayılar sabit kalır).
 * - Gönderim metni aday kodu + denetim gerekçesini taşır.
 * - Düzeltilen soru içerik sürümü değişince kapı sonuçlarını yitirir ve bu
 *   sayfadaki "Toplu kapı kontrolü" ile yeniden denetime döner.
 *
 * Güvenlik: hiçbir aday varsayılan olarak seçili değildir; düzeltme notu
 * zorunludur (≥5 karakter) ve sunucuda yeniden doğrulanır.
 */

import { useMemo, useState } from "react"
import {
  BULK_GROUP_LABELS,
  bulkRowBlockerReason,
  type BulkCandidateGroup,
  type BulkCandidateRow,
} from "@/lib/admin/bulk-gate-control"
import {
  bulkSendToCorrectionAction,
  type BulkDuzeltmeResult,
  type BulkDuzeltmeSatirDurumu,
} from "./bulk-duzeltme-actions"

export interface BulkDuzeltmePanelProps {
  batchId: string
  candidates: BulkCandidateRow[]

  /** AK-17: ortak aday havuzundan gelen seçim kümesi; verilmezse panel
   *  kendi seçim state'ini tutar. */
  selected?: string[]
  onSelectionChange?: (ids: string[]) => void
  /** AK-17: sayfadaki ortak havuz seçimi üstlendiğinde panelin kendi
   *  seçim tablosu gizlenir; yazma akışı (önizle→uygula / not→gönder)
   *  aynı kalır ve tüm seçili adayları kapsar. */
  hideSelectionTable?: boolean
}

/** Panelin varsayılan listesi: denetimde geçmeyen adaylar. */
const FAILING_GROUPS: BulkCandidateGroup[] = ["needs_fix", "technical_error"]

const DUZELTME_SATIR_DURUM_ETIKETLERI: Record<BulkDuzeltmeSatirDurumu, string> = {
  gonderildi: "Düzeltme görevi açıldı",
  mevcut_gorevden_devam: "Mevcut görevden devam",
  kayitli_beklemede: "Kayıtlı — yönlendirme bekliyor",
  basarisiz: "Başarısız",
  kapsam_disi: "Kapsam dışı",
}

function isNextRedirectError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false
  const digest = (error as { digest?: unknown }).digest
  return typeof digest === "string" && digest.startsWith("NEXT_REDIRECT")
}

/**
 * Form kimliği anahtarı: aynı panel oturumunda ikinci tıklamanın mevcut
 * isteklere dönmesini bağlar (sayfa yenilenirse RPC'nin "tek açık istek"
 * sözleşmesi devreye girer). Yalnız sunucuya gönderilir, ekranda gösterilmez.
 */
function generateSubmissionKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `toplu-${crypto.randomUUID()}`
  }
  return `toplu-${Date.now()}-${Math.floor(Math.random() * 1e9)}`
}

export default function BulkDuzeltmePanel({
  batchId,
  candidates,
  selected: externalSelected,
  onSelectionChange,
  hideSelectionTable,
}: BulkDuzeltmePanelProps) {
  const [scope, setScope] = useState<"failing" | "all">("failing")
  const [subjectFilter, setSubjectFilter] = useState<string>("")
  const [gradeFilter, setGradeFilter] = useState<string>("")
  // AK-17: sayfadaki ortak aday havuzu seçimi dışarıdan verildiğinde panel
  // dış state'i kullanır; verilmezse kendi state'ini korur (mevcut
  // kullanım/testler değişmez).
  const [innerSelected, setInnerSelected] = useState<string[]>([])
  const selected = externalSelected ?? innerSelected
  function setSelected(
    next: string[] | ((prev: string[]) => string[]),
  ) {
    if (onSelectionChange) {
      onSelectionChange(
        typeof next === "function" ? next(selected) : next,
      )
    } else {
      setInnerSelected(next)
    }
  }

  const [note, setNote] = useState("")
  const [submissionKey] = useState<string>(() => generateSubmissionKey())
  const [result, setResult] = useState<BulkDuzeltmeResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)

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

  const visibleCandidates = useMemo(() => {
    return candidates.filter((row) => {
      if (scope === "failing" && !FAILING_GROUPS.includes(row.group)) return false
      if (subjectFilter !== "" && (row.subjectName ?? "") !== subjectFilter) return false
      if (gradeFilter !== "" && String(row.gradeLevel ?? "") !== gradeFilter) return false
      return true
    })
  }, [candidates, scope, subjectFilter, gradeFilter])

  const hiddenSelectedCount = useMemo(() => {
    const visibleIds = new Set(visibleCandidates.map((row) => row.stagingQuestionId))
    return selected.filter((id) => !visibleIds.has(id)).length
  }, [selected, visibleCandidates])

  function toggleCandidate(id: string) {
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    )
  }

  function selectAllVisible() {
    setSelected((prev) => {
      const merged = new Set(prev)
      for (const row of visibleCandidates) merged.add(row.stagingQuestionId)
      return [...merged]
    })
  }

  function clearSelection() {
    setSelected([])
  }

  const noteOk = note.trim().length >= 5

  async function handleSend() {
    if (!noteOk || selected.length === 0 || sending) return
    setSending(true)
    setError(null)
    try {
      const formData = new FormData()
      formData.set("batchId", batchId)
      formData.set("note", note.trim())
      formData.set("submissionKey", submissionKey)
      for (const id of selected) formData.append("candidateIds", id)
      const sent = await bulkSendToCorrectionAction(formData)
      setResult(sent)
      if (!sent.ok && sent.satirlar.length === 0) {
        setError(sent.message)
        setResult(null)
      }
    } catch (caught) {
      if (isNextRedirectError(caught)) throw caught
      setResult(null)
      setError("Toplu düzeltme gönderimi şu anda tamamlanamadı. Lütfen tekrar deneyin.")
    } finally {
      setSending(false)
    }
  }

  return (
    <section className="space-y-6 rounded-xl border border-gray-200 bg-white p-4">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-gray-900">
          Geçmeyenleri düzeltmeye gönder
        </h2>
        <p className="text-sm text-gray-700">
          Seçili adaylar MEVCUT düzeltme kuyruğuna gönderilir (aday
          detayındaki &quot;Düzeltme iste&quot; akışıyla aynı yazıcı). Her
          gönderim aday kodunu ve denetim gerekçesini taşır. Açık düzeltme
          görevi olan adaya ikinci görev açılmaz; gönderim mevcut göreve
          döner. Düzeltme kabul edildiğinde soru bu sayfadaki &quot;Toplu
          kapı kontrolü&quot; ile yeniden denetime döner.
        </p>
      </div>

      {/* Kapsam + filtreler + seçim -------------------------------------- */}
      {!hideSelectionTable && (
      <fieldset className="space-y-2 rounded-xl border border-gray-200 p-4">
        <legend className="px-1 text-sm font-semibold text-gray-900">
          Aday seçimi ({selected.length} seçili)
        </legend>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1">
            <label
              htmlFor="duzeltme-scope"
              className="block text-sm font-medium text-gray-800"
            >
              Liste
            </label>
            <select
              id="duzeltme-scope"
              value={scope}
              onChange={(event) => setScope(event.target.value === "all" ? "all" : "failing")}
              className="min-h-11 w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
            >
              <option value="failing">Denetimde geçmeyenler</option>
              <option value="all">Tüm gruplar</option>
            </select>
          </div>
          <div className="space-y-1">
            <label
              htmlFor="duzeltme-subject-filter"
              className="block text-sm font-medium text-gray-800"
            >
              Ders filtresi
            </label>
            <select
              id="duzeltme-subject-filter"
              value={subjectFilter}
              onChange={(event) => setSubjectFilter(event.target.value)}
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
              htmlFor="duzeltme-grade-filter"
              className="block text-sm font-medium text-gray-800"
            >
              Sınıf filtresi
            </label>
            <select
              id="duzeltme-grade-filter"
              value={gradeFilter}
              onChange={(event) => setGradeFilter(event.target.value)}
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
        {hiddenSelectedCount > 0 && (
          <p className="text-xs text-amber-800" role="status">
            {hiddenSelectedCount} seçili aday bu filtrede listelenmiyor;
            gönderim seçimi yine de kapsar.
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
      )}

      {/* Not + gönderim ---------------------------------------------------- */}
      <fieldset className="space-y-3 rounded-xl border border-gray-200 p-4">
        <legend className="px-1 text-sm font-semibold text-gray-900">
          Düzeltme notu ve gönderim
        </legend>
        <div className="space-y-1">
          <label htmlFor="duzeltme-notu" className="block text-sm font-medium text-gray-800">
            Ortak düzeltme notu (zorunlu, en az 5 karakter)
          </label>
          <textarea
            id="duzeltme-notu"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            rows={3}
            maxLength={500}
            placeholder="Örneğin: Çeldirici B doğrulanabilir bilgi hatası içeriyor; ifade netleştirilmeli."
            className="w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
          />
          <p className="text-xs text-gray-600">
            Not, her adayın gönderim metnine aday kodu ve denetim gerekçesiyle
            birlikte eklenir.
          </p>
        </div>
        <button
          type="button"
          onClick={handleSend}
          disabled={!noteOk || selected.length === 0 || sending}
          className="inline-flex min-h-11 items-center justify-center rounded-xl bg-amber-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {sending
            ? "Düzeltme kuyruğuna gönderiliyor..."
            : `Geçmeyenleri düzeltmeye gönder (${selected.length})`}
        </button>
        {!noteOk && (
          <p className="text-xs text-gray-600">
            Gönderim için en az 5 karakterlik düzeltme notu yazın.
          </p>
        )}
      </fieldset>

      {/* Sonuç ------------------------------------------------------------- */}
      {error !== null && (
        <p
          role="alert"
          className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900"
        >
          {error}
        </p>
      )}
      {result !== null && (
        <section
          aria-live="polite"
          className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4"
        >
          <h3 className="text-sm font-semibold text-gray-900">
            Toplu düzeltme gönderim sonucu
          </h3>
          <p className="text-sm text-gray-800">{result.message}</p>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {(
              [
                ["Görev açılan", result.ozet.gonderilen],
                ["Mevcut göreve bağlanan", result.ozet.mevcut],
                ["Yönlendirme bekleyen", result.ozet.beklemede],
                ["Başarısız", result.ozet.basarisiz],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="rounded-lg bg-white px-3 py-2">
                <dt className="text-xs text-gray-500">{label}</dt>
                <dd className="text-lg font-semibold text-gray-900">{value}</dd>
              </div>
            ))}
          </dl>
          <ul className="max-h-96 space-y-1 overflow-y-auto">
            {result.satirlar.map((satir) => (
              <li
                key={satir.stagingQuestionId}
                className="rounded-lg bg-white px-3 py-2 text-sm text-gray-800"
              >
                <span className="font-medium">
                  #{satir.candidatePosition ?? "?"} {satir.adayKodu ?? ""}
                </span>{" "}
                <span className="text-xs text-gray-600">
                  (
                  {DUZELTME_SATIR_DURUM_ETIKETLERI[satir.durum] ?? satir.durum}
                  )
                </span>
                {satir.gorev && (
                  <span className="block text-xs text-gray-700">
                    Görev: {satir.gorev}
                  </span>
                )}
                <span className="block text-xs text-gray-700">{satir.message}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  )
}
