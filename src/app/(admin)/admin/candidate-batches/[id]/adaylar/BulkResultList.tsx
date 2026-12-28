import Link from "next/link"
import {
  BULK_GROUP_LABELS,
  bulkCodeLabel,
  bulkRowBlockerReason,
  bulkRowGateSummary,
  type BulkCandidateRow,
  type BulkCandidateGroup,
} from "@/lib/admin/bulk-gate-control"

const OPTION_LETTERS = ["A", "B", "C", "D", "E"] as const

/**
 * İnsan kararı kodları → Türkçe etiket.
 *
 * Karar değerleri kapı türüne göre değişir (migration 033/034/035/036/037).
 * Bilinmeyen bir kodda ham değer korunur (bilgi kaybı olmaz).
 */
const HUMAN_DECISION_LABELS: Record<string, string> = {
  approve: "Onaylandı",
  approve_after_correction: "Düzeltmeden sonra onaylandı",
  approve_consensus: "Uzlaşma onaylandı",
  approve_originality: "Özgünlük onaylandı",
  correct_answer_changed: "Doğru cevap değiştirildi",
  correct_classification: "Sınıflandırma düzeltildi",
  override_time: "Süre değeri düzeltildi",
  keep_for_noncommercial_review: "Ticari olmayan kullanım için incelemede tutuldu",
  reject_question: "Reddedildi",
}

/**
 * WP-10 — Grup bazlı sonuç satırları.
 *
 * Her satırda sınıf, konu/kazanım, kapı özeti ve engel nedeni bulunur.
 * Soru metni, seçenekler ve kapı kanıtları `<details>` ile sayfadan ayrılmadan
 * açılır (klavye ve ekran okuyucu ile erişilebilir, sunucuda render edilir).
 */
export default function BulkResultList({
  group,
  label,
  rows,
  batchId,
}: {
  group: BulkCandidateGroup
  label: string
  rows: BulkCandidateRow[]
  batchId: string
}) {
  return (
    <section className="space-y-2" aria-labelledby={`bulk-group-${group}`}>
      <h3 id={`bulk-group-${group}`} className="text-base font-semibold text-gray-900">
        {BULK_GROUP_LABELS[group]} ({rows.length})
      </h3>
      <p className="text-sm text-gray-600">{label}</p>

      {rows.length === 0 ? (
        <p className="text-sm text-gray-500">Bu grupta aday yok.</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((row) => {
            const summary = bulkRowGateSummary(row)
            const reason = bulkRowBlockerReason(row)
            return (
              <li
                key={row.stagingQuestionId}
                className="rounded-md border border-gray-200 bg-white p-3"
              >
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="font-medium text-gray-900">
                    #{row.candidatePosition} {row.clientQuestionId ?? ""}
                  </span>
                  <span className="text-sm text-gray-700">
                    {row.gradeLevel !== null ? `${row.gradeLevel}. sınıf` : "Sınıf yok"}
                    {row.subjectName ? ` · ${row.subjectName}` : ""}
                    {row.topicName ? ` · ${row.topicName}` : ""}
                    {row.outcomeCode ? ` · ${row.outcomeCode}` : ""}
                  </span>
                  <Link
                    href={`/admin/candidate-batches/${batchId}?candidate=${row.candidatePosition + 1}`}
                    className="inline-flex min-h-[44px] items-center text-sm font-medium text-blue-700 underline underline-offset-4 hover:text-blue-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
                  >
                    Adayı tekil sayfada aç
                  </Link>
                </div>

                <ul className="mt-2 flex flex-wrap gap-2 text-xs">
                  {summary.map((item) => (
                    <li
                      key={item.key}
                      className="rounded border border-gray-200 bg-gray-50 px-2 py-1 text-gray-800"
                    >
                      <span className="font-medium">{item.label}:</span>{" "}
                      {item.statusLabel}
                      {item.humanDecision
                        ? ` (insan kararı: ${HUMAN_DECISION_LABELS[item.humanDecision] ?? item.humanDecision})`
                        : ""}
                    </li>
                  ))}
                </ul>

                <p className="mt-2 text-sm text-gray-800">
                  <span className="font-medium">Engel nedeni:</span> {reason}
                </p>
                {row.readiness.blockers.length > 0 && (
                  <p className="mt-1 text-sm text-gray-700">
                    <span className="font-medium">Hazırlık engelleri:</span>{" "}
                    {row.readiness.blockers
                      .map((blocker) => bulkCodeLabel(blocker))
                      .join(", ")}
                  </p>
                )}

                <details className="group mt-2">
                  <summary className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium text-blue-800 underline underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700">
                    <span
                      aria-hidden="true"
                      className="transition-transform group-open:rotate-90"
                    >
                      ▸
                    </span>
                    Soru, seçenekler ve kapı kanıtlarını aç
                  </summary>
                  <div className="mt-2 space-y-2 text-sm text-gray-800">
                    <p className="whitespace-pre-wrap">{row.questionText ?? "-"}</p>
                    <ul className="space-y-1">
                      {OPTION_LETTERS.map((letter) =>
                        row.options[letter] === null ? null : (
                          <li key={letter}>
                            <span className="font-medium">{letter})</span>{" "}
                            {row.options[letter]}
                          </li>
                        )
                      )}
                    </ul>
                    <p>
                      Hazırlık:{" "}
                      {row.readiness.status === null
                        ? "değerlendirilmemiş"
                        : bulkCodeLabel(row.readiness.status)}{" "}
                      (skor {row.readiness.score ?? "-"})
                    </p>
                    {row.readiness.warnings.length > 0 && (
                      <p>
                        Uyarılar:{" "}
                        {row.readiness.warnings
                          .map((warning) => bulkCodeLabel(warning))
                          .join(", ")}
                      </p>
                    )}
                  </div>
                </details>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
