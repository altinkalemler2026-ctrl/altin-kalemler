"use client"

/**
 * AK-17 — İçerik Üretim Stüdyosu: TEK aday havuzu + ortak seçim kümesi +
 * ortak toplu işlem çubuğu + aday detay çekmecesi.
 *
 * Eskiden kasa aktarımı ve düzeltme panellerinin her biri kendi seçim
 * tablosunu tutuyordu; operatör aynı adayı iki kez seçiyordu. Bu bileşen
 * seçimi tek yerde tutar ve aşağıdaki iki panele kontrollü prop olarak
 * verir. YAZMA SÖZLEŞMESİ DEĞİŞMEDİ: her panel kendi önizleme→tek yazma
 * noktası akışını çalıştırır (önizleme yazmaz; uygulama sunucuda kapsamı
 * yeniden türetir). Havuz yalnız seçim + görselleştirme katmanıdır.
 *
 * Veri: sayfadaki `get_bulk_gate_control_status` anlık görüntüsünün
 * satırları yeniden kullanılır — ek sorgu atılmaz. Soru metni ve şıklar
 * satırla birlikte geldiği için çekmece de ek istek yapmaz.
 */

import { useMemo, useState } from "react"
import {
  BULK_GROUP_LABELS,
  BULK_GROUP_ORDER,
  bulkRowBlockerReason,
  type BulkCandidateRow,
} from "@/lib/admin/bulk-gate-control"
import BulkDuzeltmePanel from "./BulkDuzeltmePanel"
import BulkKasaTransferPanel from "./BulkKasaTransferPanel"

export interface AdayHavuzuProps {
  batchId: string
  candidates: BulkCandidateRow[]
}

export default function AdayHavuzu({
  batchId,
  candidates,
}: AdayHavuzuProps) {
  const [selected, setSelected] = useState<string[]>([])
  const [groupFilter, setGroupFilter] = useState<string>("")
  const [subjectFilter, setSubjectFilter] = useState<string>("")
  const [gradeFilter, setGradeFilter] = useState<string>("")
  const [openId, setOpenId] = useState<string | null>(null)

  const subjectNames = useMemo(() => {
    const set = new Set<string>()
    for (const row of candidates) if (row.subjectName) set.add(row.subjectName)
    return [...set].sort((a, b) => a.localeCompare(b, "tr"))
  }, [candidates])
  const grades = useMemo(() => {
    const set = new Set<number>()
    for (const row of candidates)
      if (row.gradeLevel !== null) set.add(row.gradeLevel)
    return [...set].sort((a, b) => a - b)
  }, [candidates])

  const filtered = useMemo(
    () =>
      candidates.filter((row) => {
        if (groupFilter && row.group !== groupFilter) return false
        if (subjectFilter && row.subjectName !== subjectFilter) return false
        if (gradeFilter && String(row.gradeLevel ?? "") !== gradeFilter)
          return false
        return true
      }),
    [candidates, groupFilter, subjectFilter, gradeFilter],
  )

  function toggle(id: string) {
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    )
  }

  function selectAllVisible() {
    setSelected((prev) => {
      const merged = new Set(prev)
      for (const row of filtered) merged.add(row.stagingQuestionId)
      return [...merged]
    })
  }

  const hiddenSelectedCount = useMemo(() => {
    const visibleIds = new Set(
      filtered.map((row) => row.stagingQuestionId),
    )
    return selected.filter((id) => !visibleIds.has(id)).length
  }, [selected, filtered])

  return (
    <div className="space-y-4">
      {/* Ortak havuz ------------------------------------------------------ */}
      <section
        id="aday-havuzu"
        className="scroll-mt-4 space-y-3 rounded-xl border border-gray-200 bg-white p-4"
        aria-label="Ortak aday havuzu"
      >
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">
              Aday havuzu — tek seçim kümesi
            </h2>
            <p className="text-sm text-gray-700">
              Buradaki seçim hem kasa aktarımı hem düzeltme için geçerlidir.
              Hiçbir aday varsayılan olarak seçili değildir.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={selectAllVisible}
              disabled={filtered.length === 0}
              className="inline-flex min-h-11 items-center justify-center rounded-xl border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              Filtrelenenleri seç ({filtered.length})
            </button>
            <button
              type="button"
              onClick={() => setSelected([])}
              disabled={selected.length === 0}
              className="inline-flex min-h-11 items-center justify-center rounded-xl border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              Seçimi temizle
            </button>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block text-sm font-medium text-gray-800">
            Grup filtresi
            <select
              value={groupFilter}
              onChange={(e) => setGroupFilter(e.target.value)}
              className="mt-1 w-full min-h-11 rounded-lg border border-gray-300 px-2"
            >
              <option value="">Tüm gruplar</option>
              {BULK_GROUP_ORDER.map((g) => (
                <option key={g} value={g}>
                  {BULK_GROUP_LABELS[g]}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm font-medium text-gray-800">
            Ders filtresi
            <select
              value={subjectFilter}
              onChange={(e) => setSubjectFilter(e.target.value)}
              className="mt-1 w-full min-h-11 rounded-lg border border-gray-300 px-2"
            >
              <option value="">Tüm dersler</option>
              {subjectNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm font-medium text-gray-800">
            Sınıf filtresi
            <select
              value={gradeFilter}
              onChange={(e) => setGradeFilter(e.target.value)}
              className="mt-1 w-full min-h-11 rounded-lg border border-gray-300 px-2"
            >
              <option value="">Tüm sınıflar</option>
              {grades.map((g) => (
                <option key={g} value={String(g)}>
                  {g}. sınıf
                </option>
              ))}
            </select>
          </label>
        </div>

        {hiddenSelectedCount > 0 && (
          <p className="text-xs text-amber-800" role="status">
            {hiddenSelectedCount} seçili aday bu filtrede listelenmiyor;
            işlemler seçimin tamamını kapsar. Önizleme ile doğrulayın.
          </p>
        )}

        <ul className="max-h-[32rem] space-y-1 overflow-y-auto rounded-lg bg-gray-50 p-2">
          {filtered.length === 0 ? (
            <li className="px-3 py-6 text-center text-sm text-gray-600">
              Bu filtrede aday bulunmuyor.
            </li>
          ) : (
            filtered.map((row) => {
              // Panel davranışıyla birebir: seçim engellenmez, engel
              // metni gösterilir; yazma kapıları sunucuda işler.
              const blocker = bulkRowBlockerReason(row) || null
              const open = openId === row.stagingQuestionId
              return (
                <li
                  key={row.stagingQuestionId}
                  className="rounded-lg bg-white"
                >
                  <div className="flex items-start gap-3 px-3 py-2">
                    <input
                      type="checkbox"
                      aria-label={`Aday ${row.clientQuestionId ?? row.candidatePosition} seç`}
                      checked={selected.includes(row.stagingQuestionId)}
                      onChange={() => toggle(row.stagingQuestionId)}
                      className="mt-1 h-5 w-5 shrink-0"
                    />
                    <span className="min-w-0 flex-1 text-sm text-gray-800">
                      <span className="font-medium">
                        #{row.candidatePosition} {row.clientQuestionId ?? ""}
                      </span>{" "}
                      <span className="inline-flex items-center rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700">
                        {BULK_GROUP_LABELS[row.group]}
                      </span>
                      <span className="block text-xs text-gray-600">
                        {row.gradeLevel !== null
                          ? `${row.gradeLevel}. sınıf`
                          : "Sınıf yok"}
                        {row.subjectName ? ` · ${row.subjectName}` : ""}
                        {blocker ? ` · ${blocker}` : ""}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setOpenId(open ? null : row.stagingQuestionId)}
                      aria-expanded={open}
                      className="inline-flex min-h-11 shrink-0 items-center rounded-lg border border-gray-300 px-3 text-sm font-medium text-gray-700 hover:bg-gray-50"
                    >
                      {open ? "Detayı kapat" : "Detay"}
                    </button>
                  </div>
                  {open && (
                    <div className="border-t border-gray-100 px-3 py-3 text-sm text-gray-800">
                      <p className="whitespace-pre-line font-medium">
                        {row.questionText ?? "Soru metni taşınamadı."}
                      </p>
                      {row.options ? (
                        <ul className="mt-2 space-y-1">
                          {(["A", "B", "C", "D", "E"] as const).map((k) => {
                            const metin = (row.options as Record<string, string | null>)[k]
                            return metin ? (
                              <li key={k}>
                                <span className="font-semibold">{k})</span>{" "}
                                {metin}
                              </li>
                            ) : null
                          })}
                        </ul>
                      ) : null}
                      {blocker && (
                        <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                          İşlem engeli: {blocker}
                        </p>
                      )}
                    </div>
                  )}
                </li>
              )
            })
          )}
        </ul>
      </section>

      {/* Ortak toplu işlem çubuğu ---------------------------------------- */}
      <div
        className="sticky bottom-0 z-10 flex flex-wrap items-center gap-3 rounded-xl border border-gray-300 bg-white/95 p-3 shadow-lg backdrop-blur"
        aria-label="Ortak toplu işlem çubuğu"
      >
        <span className="text-sm font-semibold text-gray-900">
          {selected.length} aday seçili
        </span>
        <span className="hidden text-xs text-gray-600 sm:inline">
          İşlem, panelin kendi önizleme/onay adımından geçer — bu çubuk
          yalnızca seçim ve yönlendirme yapar.
        </span>
        <span className="ml-auto flex flex-wrap gap-2">
          <a
            href="#kasa-aktarim"
            className="inline-flex min-h-11 items-center justify-center rounded-xl border border-emerald-600 px-4 py-2 text-sm font-semibold text-emerald-700 hover:bg-emerald-50"
          >
            Kasaya aktar (önizle → uygula)
          </a>
          <a
            href="#duzeltme-gonder"
            className="inline-flex min-h-11 items-center justify-center rounded-xl border border-sky-600 px-4 py-2 text-sm font-semibold text-sky-700 hover:bg-sky-50"
          >
            Düzeltmeye gönder
          </a>
        </span>
      </div>

      {/* Yazma panelleri — seçim artık dışarıdan -------------------------- */}
      <div id="kasa-aktarim" className="scroll-mt-4">
        <BulkKasaTransferPanel
          batchId={batchId}
          candidates={candidates}
          selected={selected}
          onSelectionChange={setSelected}
          hideSelectionTable
        />
      </div>
      <div id="duzeltme-gonder" className="scroll-mt-4">
        <BulkDuzeltmePanel
          batchId={batchId}
          candidates={candidates}
          selected={selected}
          onSelectionChange={setSelected}
          hideSelectionTable
        />
      </div>
    </div>
  )
}
