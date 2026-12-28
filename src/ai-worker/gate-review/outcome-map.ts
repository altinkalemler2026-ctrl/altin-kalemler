/**
 * WP-10 — Kazanım haritası ayrıştırıcı (saf; yan etkisiz).
 *
 * Tekil koşum (run-gate-work) müfredat kapısında `--outcome-map`
 * dosyasını okur. Harita iki biçimi destekler:
 *   1) Record<code, uuid> — eski biçim (yalnız kazanım kimliği)
 *   2) [{code, uuid?, outcome_id?, topic_id?, subtopic_id?}] — DB
 *      `get_canonical_outcome_codes` çıktısından türetilen zengin
 *      biçim: seçilen kazanımın DOĞRULANMIŞ DB satırındaki
 *      konu/alt-konu değerini taşır (uydurma yok; NULL DB gerçeğidir).
 *
 * Öncelik kuralı: seçilen kodun harita girdisi VARSAYALIMLA değil,
 * DB kaydından gelir; statik `--topic-id`/`--subtopic-id` girdisi
 * yalnız harita değeri yoksa kullanılır (geriye dönük uyum).
 *
 * TDE kimlik sözleşmesi (2026-10-28, S1+S3):
 * TDE çatı kodları (`TDE1.1` vb.) resmî yapı gereği birden fazla
 * temada TEKRAR EDER. Bu yüzden aynı kod birden fazla DB satırına
 * çıkabilir. Eski davranış "ilk görüleni sabitle" (first-seen) idi ve
 * sessizce YANLIŞ temaya bağlayabiliyordu. Yeni sözleşme:
 *   - `get(code)` yalnız TEKİL kodlar için girdi döndürür.
 *   - Çoklu kod `ambiguousCodes` içinde açıkça işaretlenir.
 *   - `resolveOutcome` çoklu kodda scope olmadan NULL döner (fail-closed).
 *   - `resolveOutcomeDetailed` (sınıf, tema) kapsamıyla TEK satıra
 *     çözümler; kapsam yoksa/eksikse `ambiguous`, kapsam dışıysa
 *     `scope_mismatch` döner. Sessiz seçim YOKTUR.
 *   - 5 dersin (MAT/FIZ/KIM/BIY/COG) kodları tekil kaldığı için
 *     kapsamsız çözümleme davranışı birebir korunur.
 */

import { catiKoduMu } from "../../lib/curriculum/outcome-display.ts"

export interface OutcomeMapEntry {
  code: string
  outcomeId: string | null
  topicId: string | null
  subtopicId: string | null
  /** DB'den geliyorsa sınıf düzeyi; yoksa null (eski biçim). */
  gradeLevel: number | null
}

export interface ResolvedOutcome {
  outcomeId: string | null
  topicId: string | null
  subtopicId: string | null
}

/** Çözümleme kapsamı: hangi sınıf ve hangi tema bağlamında? */
export interface OutcomeScope {
  gradeLevel?: number | null
  topicId?: string | null
}

export type OutcomeResolution =
  | { status: "resolved"; outcome: ResolvedOutcome; entry: OutcomeMapEntry }
  | { status: "not_found" }
  | { status: "ambiguous"; candidates: number }
  | { status: "scope_mismatch"; candidates: number }

export interface OutcomeMap {
  /** kod → o koda ait TÜM farklı DB kayıtları (tekrarlar dahil). */
  readonly groups: ReadonlyMap<string, readonly OutcomeMapEntry[]>
  /** Farklı kod sayısı (Map.size uyumu). */
  readonly size: number
  /** Birden fazla farklı DB satırına çıkan kodlar (ör. TDE1.1). */
  readonly ambiguousCodes: ReadonlySet<string>
  /** Yalnız TEKİL kodlar için girdi döndürür; çoklu kodda undefined. */
  get(code: string): OutcomeMapEntry | undefined
  /** Haritadaki tüm kodlar. */
  keys(): IterableIterator<string>
}

function readString(value: unknown): string | null {
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim()
  }
  return null
}

function readGrade(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value)) return value
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value.trim())
    if (Number.isInteger(parsed)) return parsed
  }
  return null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** Aynı DB satırını iki kez saymayı önleyen kimlik anahtarı. */
function entryKey(entry: OutcomeMapEntry): string {
  return [
    entry.outcomeId ?? "-",
    entry.topicId ?? "-",
    entry.subtopicId ?? "-",
    entry.gradeLevel ?? "-",
  ].join("|")
}

function buildMap(entries: OutcomeMapEntry[]): OutcomeMap {
  const groups = new Map<string, OutcomeMapEntry[]>()
  for (const entry of entries) {
    const list = groups.get(entry.code)
    if (list === undefined) {
      groups.set(entry.code, [entry])
      continue
    }
    if (!list.some((existing) => entryKey(existing) === entryKey(entry))) {
      list.push(entry)
    }
  }

  const ambiguousCodes = new Set<string>()
  const unique = new Map<string, OutcomeMapEntry>()
  for (const [code, list] of groups) {
    if (list.length === 1) unique.set(code, list[0])
    else ambiguousCodes.add(code)
  }

  return {
    groups,
    get size() {
      return groups.size
    },
    ambiguousCodes,
    get(code: string) {
      return unique.get(code)
    },
    keys() {
      return groups.keys()
    },
  }
}

/** Haritayı güvenli biçimde ayrıştırır; geçersiz girdiler ATLANIR. */
export function parseOutcomeMap(raw: unknown): OutcomeMap {
  const entries: OutcomeMapEntry[] = []

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!isRecord(item)) continue
      const code = readString(item["code"])
      if (code === null) continue
      entries.push({
        code,
        outcomeId:
          readString(item["outcome_id"]) ?? readString(item["uuid"]) ?? null,
        topicId: readString(item["topic_id"]),
        subtopicId: readString(item["subtopic_id"]),
        gradeLevel:
          readGrade(item["grade_level"]) ?? readGrade(item["gradeLevel"]),
      })
    }
    return buildMap(entries)
  }

  if (isRecord(raw)) {
    for (const [code, value] of Object.entries(raw)) {
      const outcomeId = readString(value)
      if (outcomeId === null) continue
      const trimmed = code.trim()
      if (trimmed.length === 0) continue
      entries.push({
        code: trimmed,
        outcomeId,
        topicId: null,
        subtopicId: null,
        gradeLevel: null,
      })
    }
  }

  return buildMap(entries)
}

/**
 * Seçilen kazanımın DB kökenli bağlamını döndürür.
 * Çatı kodları (TDE1.1 vb.) KAPSAMSIZ ASLA çözülmez → null.
 * Kod çokluysa (ör. TDE çatı kodu) da null döner (fail-closed).
 */
export function resolveOutcome(
  map: OutcomeMap,
  code: string
): ResolvedOutcome | null {
  if (catiKoduMu(code)) return null
  const entry = map.get(code)
  if (entry === undefined) return null
  return {
    outcomeId: entry.outcomeId,
    topicId: entry.topicId,
    subtopicId: entry.subtopicId,
  }
}

function matchesScope(entry: OutcomeMapEntry, scope: OutcomeScope): boolean {
  if (scope.topicId != null && entry.topicId !== scope.topicId) return false
  if (scope.gradeLevel != null) {
    // Sınıf kapsamı verildiyse girdinin sınıfı DA doğrulanabilir OLMALI;
    // sınıfsız girdiyle sınıf kapsamını "eşleşti" saymak fail-closed ilkesine aykırıdır.
    if (entry.gradeLevel == null) return false
    if (entry.gradeLevel !== scope.gradeLevel) return false
  }
  return true
}

/**
 * Kapsam duyarlı çözümleme.
 *
 * ÇATI KODLARI (TDE1.1 vb.) grubun TEK girdiye düşmesi durumunda bile
 * kapsam (sınıf/tema) OLMADAN asla çözülmez: kısmi TDE yüklemesinde tek
 * girdi, başka bir temanın satırı eksikken yanlış bağlamanın ta kendisidir.
 * Çatı olmayan kodlarda (5 ders) tek girdi kapsamsız da çözümlenir —
 * eski davranış birebir korunur.
 */
export function resolveOutcomeDetailed(
  map: OutcomeMap,
  code: string,
  scope: OutcomeScope = {}
): OutcomeResolution {
  const group = map.groups.get(code)

  if (group === undefined) return { status: "not_found" }

  if (catiKoduMu(code)) {
    const hasScope = scope.topicId != null || scope.gradeLevel != null
    if (!hasScope) {
      return { status: "ambiguous", candidates: group.length }
    }
    const candidates = group.filter((entry) => matchesScope(entry, scope))
    if (candidates.length === 1) {
      return {
        status: "resolved",
        entry: candidates[0],
        outcome: {
          outcomeId: candidates[0].outcomeId,
          topicId: candidates[0].topicId,
          subtopicId: candidates[0].subtopicId,
        },
      }
    }
    if (candidates.length === 0) {
      return { status: "scope_mismatch", candidates: group.length }
    }
    return { status: "ambiguous", candidates: candidates.length }
  }

  if (group.length === 1) {
    return {
      status: "resolved",
      entry: group[0],
      outcome: {
        outcomeId: group[0].outcomeId,
        topicId: group[0].topicId,
        subtopicId: group[0].subtopicId,
      },
    }
  }

  const hasScope =
    scope.topicId != null || scope.gradeLevel != null
  const candidates = hasScope
    ? group.filter((entry) => matchesScope(entry, scope))
    : group

  if (candidates.length === 1) {
    return {
      status: "resolved",
      entry: candidates[0],
      outcome: {
        outcomeId: candidates[0].outcomeId,
        topicId: candidates[0].topicId,
        subtopicId: candidates[0].subtopicId,
      },
    }
  }

  if (candidates.length === 0) {
    return { status: "scope_mismatch", candidates: group.length }
  }

  return { status: "ambiguous", candidates: candidates.length }
}
