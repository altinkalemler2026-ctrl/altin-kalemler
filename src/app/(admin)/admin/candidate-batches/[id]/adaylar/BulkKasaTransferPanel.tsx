"use client"

/**
 * AK-BULK-KASA-01 — Seçili adayları kendi hedef haftalık kasalarına toplu
 * aktarma paneli (istemci bileşeni).
 *
 * İki adımlı yazma modeli (Toplu kapı kontrolü ile aynı desen):
 *   1. "Hedef kasaları önizle" — YAZMAZ. Sunucuda 178 ile her adayın hedef
 *      kasasını çözer; aktarılabilir / bekleyen / zaten yerleşik sayılarını
 *      ve gerekçeleri gösterir.
 *   2. "Kasalara aktar" — YALNIZ önizleme sonrası belirir, tek tıklamadır.
 *      Sunucu hedefi her aday için YENİDEN çözer; belirsiz/onaysız aday
 *      yazıcıya gitmez, mükerrer yerleşim 'already' ile sıfır artış döner.
 *
 * Güvenlik: hiçbir aday varsayılan olarak seçili gelmez; kapsam ve hedef
 * sunucuda yeniden türetilir, istemci bilgisi güvenilmez.
 */

import { useMemo, useRef, useState } from "react"
import {
  BULK_GROUP_LABELS,
  type BulkCandidateRow,
} from "@/lib/admin/bulk-gate-control"
import {
  executeBulkKasaTransferAction,
  previewBulkKasaTransferAction,
  type BulkKasaAktarimSonucu,
  type BulkKasaSatirDurumu,
} from "./bulk-kasa-aktarim-actions"

export interface BulkKasaTransferPanelProps {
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

const KASA_SATIR_DURUM_ETIKETLERI: Record<BulkKasaSatirDurumu, string> = {
  aktarilabilir: "Aktarılabilir",
  onay_bekliyor: "Nihai onay bekliyor",
  secur_bekliyor: "Seçim bekliyor",
  engelli: "Engelli",
  zaten_yerlesik: "Zaten yerleşik",
  yerlesti: "Yerleşti",
  basarisiz: "Başarısız",
  kapsam_disi: "Kapsam dışı",
}

function isNextRedirectError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false
  const digest = (error as { digest?: unknown }).digest
  return typeof digest === "string" && digest.startsWith("NEXT_REDIRECT")
}

export default function BulkKasaTransferPanel({
  batchId,
  candidates,
  selected: externalSelected,
  onSelectionChange,
  hideSelectionTable,
}: BulkKasaTransferPanelProps) {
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

  const [preview, setPreview] = useState<BulkKasaAktarimSonucu | null>(null)
  const [assignment, setAssignment] = useState<BulkKasaAktarimSonucu | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [transferring, setTransferring] = useState(false)
  const previewHeadingRef = useRef<HTMLHeadingElement>(null)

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
      if (subjectFilter !== "" && (row.subjectName ?? "") !== subjectFilter) return false
      if (gradeFilter !== "" && String(row.gradeLevel ?? "") !== gradeFilter) return false
      return true
    })
  }, [candidates, subjectFilter, gradeFilter])

  const hiddenSelectedCount = useMemo(() => {
    const visibleIds = new Set(visibleCandidates.map((row) => row.stagingQuestionId))
    return selected.filter((id) => !visibleIds.has(id)).length
  }, [selected, visibleCandidates])

  function toggleCandidate(id: string) {
    setPreview(null)
    setAssignment(null)
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    )
  }

  function selectAllVisible() {
    setPreview(null)
    setAssignment(null)
    setSelected((prev) => {
      const merged = new Set(prev)
      for (const row of visibleCandidates) merged.add(row.stagingQuestionId)
      return [...merged]
    })
  }

  function clearSelection() {
    setPreview(null)
    setAssignment(null)
    setSelected([])
  }

  function buildFormData(): FormData {
    const formData = new FormData()
    formData.set("batchId", batchId)
    for (const id of selected) formData.append("candidateIds", id)
    return formData
  }

  async function handlePreview() {
    setPreviewing(true)
    setError(null)
    setAssignment(null)
    try {
      const result = await previewBulkKasaTransferAction(buildFormData())
      setPreview(result)
      if (!result.ok && result.satirlar.length === 0) {
        setError(result.message)
        setPreview(null)
        return
      }
      previewHeadingRef.current?.focus()
    } catch (caught) {
      if (isNextRedirectError(caught)) throw caught
      setPreview(null)
      setError("Hedef kasa önizlemesi şu anda alınamadı. Lütfen tekrar deneyin.")
    } finally {
      setPreviewing(false)
    }
  }

  async function handleTransfer() {
    if (preview === null || transferring) return
    setTransferring(true)
    setError(null)
    try {
      const result = await executeBulkKasaTransferAction(buildFormData())
      setAssignment(result)
      setPreview(null)
    } catch (caught) {
      if (isNextRedirectError(caught)) throw caught
      setAssignment(null)
      setError("Kasa aktarımı şu anda tamamlanamadı. Lütfen tekrar deneyin.")
    } finally {
      setTransferring(false)
    }
  }

  const transferableCount = preview?.ozet.aktarilabilir ?? 0

  function renderResultBlock(result: BulkKasaAktarimSonucu, heading: string) {
    return (
      <section
        aria-live="polite"
        className="space-y-3 rounded-xl border border-gray-300 bg-gray-50 p-4"
      >
        <h3 className="text-sm font-semibold text-gray-900">{heading}</h3>
        <p className="text-sm text-gray-800">{result.message}</p>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {(
            [
              ["Aktarılabilir", result.ozet.aktarilabilir],
              ["Yerleşen", result.ozet.yerlesen],
              ["Zaten yerleşik", result.ozet.zaten],
              ["Bekleyen", result.ozet.bekleyen],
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
                ({KASA_SATIR_DURUM_ETIKETLERI[satir.durum] ?? satir.durum})
              </span>
              {satir.kasaKodu && (
                <span className="block text-xs text-gray-700">
                  Hedef kasa: {satir.kasaKodu}
                  {satir.soruKodu ? ` · Soru: ${satir.soruKodu}` : ""}
                </span>
              )}
              {satir.gerekce && (
                <span className="block text-xs text-gray-700">{satir.gerekce}</span>
              )}
            </li>
          ))}
        </ul>
      </section>
    )
  }

  return (
    <section className="space-y-6 rounded-xl border border-gray-200 bg-white p-4">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-gray-900">
          Haftalık kasaya toplu aktarım
        </h2>
        <p className="text-sm text-gray-700">
          Seçili adayların hedef kasaları sunucuda her aday için yeniden
          çözülür (aday detayındaki &quot;Haftalık kasaya aktar&quot; akışıyla
          birebir aynı kapılar). Nihai onayı olmayan, hedefi veya alt konusu
          belirsiz aday hiçbir yazma adımına gitmez ve gerekçesiyle
          &quot;bekliyor&quot; olarak listelenir. Zaten yerleşik sorular
          yeniden eklenmez; ikinci çalıştırma sayıları değiştirmez.
        </p>
      </div>

      {/* Filtreler + seçim ---------------------------------------------- */}
      {!hideSelectionTable && (
      <fieldset className="space-y-2 rounded-xl border border-gray-200 p-4">
        <legend className="px-1 text-sm font-semibold text-gray-900">
          Aday seçimi ({selected.length} seçili)
        </legend>
        <p className="text-xs text-gray-600">
          Hiçbir aday varsayılan olarak seçili değildir. Yalnız nihai onayı
          tamamlanmış adaylar yerleşebilir; diğerleri gerekçesiyle bekler.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label
              htmlFor="kasa-subject-filter"
              className="block text-sm font-medium text-gray-800"
            >
              Ders filtresi
            </label>
            <select
              id="kasa-subject-filter"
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
              htmlFor="kasa-grade-filter"
              className="block text-sm font-medium text-gray-800"
            >
              Sınıf filtresi
            </label>
            <select
              id="kasa-grade-filter"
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
        {hiddenSelectedCount > 0 && (
          <p className="text-xs text-amber-800" role="status">
            {hiddenSelectedCount} seçili aday bu filtrede listelenmiyor;
            aktarım seçimi yine de kapsar. Önizleme ile doğrulayın.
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
                  </span>
                </label>
              </li>
            ))
          )}
        </ul>
      </fieldset>
      )}

      {/* Önizleme + aktarma ---------------------------------------------- */}
      <div className="space-y-3">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={handlePreview}
            disabled={previewing || transferring || selected.length === 0}
            className="inline-flex min-h-11 items-center justify-center rounded-xl border border-emerald-600 px-5 py-2.5 text-sm font-semibold text-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {previewing
              ? "Hedefler çözülüyor..."
              : "Hedef kasaları önizle (yazmaz)"}
          </button>
        </div>

        {error !== null && (
          <p
            role="alert"
            className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900"
          >
            {error}
          </p>
        )}

        {preview !== null && (
          <section
            aria-labelledby="kasa-preview-heading"
            className="space-y-3 rounded-xl border border-emerald-300 bg-emerald-50 p-4"
          >
            <h3
              id="kasa-preview-heading"
              ref={previewHeadingRef}
              tabIndex={-1}
              className="text-sm font-semibold text-gray-900 outline-none"
            >
              Hedef kasa önizlemesi
            </h3>
            <p className="text-sm text-gray-800">{preview.message}</p>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {(
                [
                  ["Aktarılabilir", preview.ozet.aktarilabilir],
                  ["Zaten yerleşik", preview.ozet.zaten],
                  ["Bekleyen", preview.ozet.bekleyen],
                  ["Başarısız", preview.ozet.basarisiz],
                ] as const
              ).map(([label, value]) => (
                <div key={label} className="rounded-lg bg-white px-3 py-2">
                  <dt className="text-xs text-gray-500">{label}</dt>
                  <dd className="text-lg font-semibold text-gray-900">{value}</dd>
                </div>
              ))}
            </dl>
            <ul className="max-h-96 space-y-1 overflow-y-auto">
              {preview.satirlar.map((satir) => (
                <li
                  key={satir.stagingQuestionId}
                  className="rounded-lg bg-white px-3 py-2 text-sm text-gray-800"
                >
                  <span className="font-medium">
                    #{satir.candidatePosition ?? "?"} {satir.adayKodu ?? ""}
                  </span>{" "}
                  <span className="text-xs text-gray-600">
                    ({KASA_SATIR_DURUM_ETIKETLERI[satir.durum] ?? satir.durum})
                  </span>
                  {satir.kasaKodu && (
                    <span className="block text-xs text-gray-700">
                      Hedef kasa: {satir.kasaKodu}
                    </span>
                  )}
                  {satir.gerekce && (
                    <span className="block text-xs text-gray-700">{satir.gerekce}</span>
                  )}
                </li>
              ))}
            </ul>
            <p className="text-xs text-gray-700">
              Aktarma düğmesi yalnız bu önizlemeden sonra görünür. Her soru
              KENDİ hedef kasasına yerleşir; bekleyen satırlar için önce
              aday detayındaki engel giderilir.
            </p>
            <button
              type="button"
              onClick={handleTransfer}
              disabled={transferring || transferableCount === 0}
              className="inline-flex min-h-11 items-center justify-center rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {transferring
                ? "Kasalara aktarılıyor..."
                : `Önizlenen ${transferableCount} adayı kasalara aktar`}
            </button>
          </section>
        )}

        {assignment !== null &&
          renderResultBlock(assignment, "Aktarım sonucu")}
      </div>
    </section>
  )
}
