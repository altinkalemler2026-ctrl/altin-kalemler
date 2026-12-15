/**
 * AK-QV-03B-PRE — claim/görev yoklama döngüsü (run-bulk-gate-work'ten ayrıldı).
 *
 * Sözleşme:
 * - `--once` + claim HATASI: yeniden deneme YOK — hata loglanır ve çıkış
 *   kodu 1 ile sonlanır (sonsuza dek claim döngüsü kurulmaz).
 * - `--once` + boş kuyruk: log + çıkış kodu 0.
 * - `--once` + başarılı görev: tek parti işlenir, çıkış kodu 0.
 * - Sürekli mod (once=false): mevcut davranış birebir korunur — claim hatası
 *   veya boş kuyruk loglanır, pollMs beklenip yeniden denenir.
 *
 * Döngü saf bağımlılıklarla (claim/handleTasks/sleep/log) çalışır; hedefli
 * testler ağ/DB olmadan üç senaryoyu (hatalı claim, boş kuyruk, başarılı
 * görev) doğrudan doğrular.
 */

import type { BulkClaimedTask } from "./bulk-gate-task"

export type ClaimResult = {
  data: unknown
  /** Önceden maskelenmiş hata metni; başarıda null. */
  error: string | null
}

export type ClaimLoopDeps = {
  once: boolean
  pollMs: number
  claim: () => Promise<ClaimResult>
  handleTasks: (tasks: BulkClaimedTask[]) => Promise<void>
  sleep: (ms: number) => Promise<void>
  log: (message: string) => void
  logError: (message: string) => void
}

/** RPC yanıtından savunmacı görev listesi çıkarımı. */
export function extractClaimedTasks(data: unknown): BulkClaimedTask[] {
  if (typeof data !== "object" || data === null) return []
  const rawTasks = (data as { tasks?: unknown }).tasks
  if (!Array.isArray(rawTasks)) return []
  return rawTasks.filter(
    (entry): entry is BulkClaimedTask =>
      typeof entry === "object" && entry !== null
  )
}

/** Döngüyü çalıştırır; sürecin çıkış kodunu döndürür. */
export async function runClaimLoop(deps: ClaimLoopDeps): Promise<number> {
  for (;;) {
    const { data, error } = await deps.claim()

    if (error) {
      deps.logError(`claim_bulk_gate_tasks hatası: ${error}`)
      if (deps.once) {
        deps.logError(
          "--once modunda claim hatası — yeniden deneme yok, çıkılıyor (kod 1)."
        )
        return 1
      }
      await deps.sleep(deps.pollMs)
      continue
    }

    const tasks = extractClaimedTasks(data)

    if (tasks.length === 0) {
      if (deps.once) {
        deps.log("Kuyruk boş — döngü sonlandı.")
        return 0
      }
      await deps.sleep(deps.pollMs)
      continue
    }

    await deps.handleTasks(tasks)

    if (deps.once) return 0
  }
}
