/**
 * WP-10 — Toplu kapı kontrol worker'ı.
 *
 * Kullanım:
 *   npx tsx src/ai-worker/gate-review/run-bulk-gate-work.ts \
 *     --worker-id bulk-1 \
 *     --limit 4 --concurrency 2 \
 *     --out-dir /tmp/opencode/bulk-gate-run \
 *     [--once] [--poll-ms 5000] [--bin <opencode>] [--kuyruk gercek|test|hepsi]
 *
 * Akış (her görev için):
 *   [1/5] Görev al (lease; durdurulmuş koşularda YENİ iş alınmaz)
 *   [2/5] İçerik karşılaştırması — plan anından değiştiyse model çağrısı
 *         YAPILMAZ, görev fail-closed teknik hata olarak işaretlenir
 *   [3/5] Kör istem + gerçek model çağrısı (ücretli model; gövde loglanmaz)
 *   [4/5] Sözleşme doğrulama + RPC gönderimi (değerler yalnız gerçek yanıttan)
 *   [5/5] Görev tamamlama (zincir adımı DB'de açılır: 2. çözücü / 2. gözden
 *         geçiren)
 *
 * Politikalar:
 * - Sınırlı eşzamanlılık (--concurrency) ve sınırlı parti (--limit).
 * - Aynı hata için en fazla 3 deneme; hata geri çekilir (requeue) ve
 *   gecikmeyle yeniden denenir, hakkı bitince görev "failed" olur ve
 *   BAŞARI SAYILMAZ.
 * - Mükerrer gönderim RPC guard'ıyla engellenir; hata teknik hata olarak
 *   raporlanır, sahte sonuç YAZILMAZ.
 * - Durdurma yeni iş alımını keser; devam eden görevler yazımını tamamlar.
 * - Kanonik kazanım kodları müfredat kapısının kural kitabıdır; doğrulanmış
 *   DB kaydından okunur (uydurma yok).
 */

import { createHash } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { createClient, type SupabaseClient } from "@supabase/supabase-js"

import {
  buildCurriculumPrompt,
  buildQualityPrompt,
  buildSolvePrompt,
  parseCurriculumReply,
  parseQualityReply,
  parseSolveReply,
  type GateBlindContext,
  type GateCliSubmitParams,
} from "./prompt-builder.ts"
import { OpenCodeCliChannel } from "./opencode-cli-provider.ts"
import {
  buildAnswerSubmitParams,
  buildCurriculumSubmitParams,
  buildQualitySubmitParams,
} from "./gate-submitter.ts"
import {
  buildBulkBlindContext,
  compareContentSnapshots,
  decideTaskFailure,
  isDuplicateSubmitGuard,
  taskRoleNumber,
  toGateRpcArgs,
  type BulkClaimedTask,
} from "./bulk-gate-task.ts"
import {
  parseOutcomeMap,
  resolveOutcomeDetailed,
  type OutcomeMap,
} from "./outcome-map.ts"
import { runClaimLoop } from "./claim-loop.ts"
import { catiKoduMu } from "../../lib/curriculum/outcome-display.ts"

interface Args {
  workerId: string
  limit: number
  concurrency: number
  outDir: string
  pollMs: number
  once: boolean
  bin?: string
  /** 186 kuyruk ayrımı: 'gercek' (varsayılan), 'test' (qa_fixture), 'hepsi'. */
  kuyruk: "gercek" | "test" | "hepsi"
}

const KUYRUK_DEGERLERI = ["gercek", "test", "hepsi"] as const

function readArgs(argv: readonly string[]): Args {
  const get = (key: string): string => {
    const index = argv.indexOf(key)
    return index >= 0 ? (argv[index + 1] ?? "") : ""
  }
  const limit = Number(get("--limit"))
  const concurrency = Number(get("--concurrency"))
  const pollMs = Number(get("--poll-ms"))
  const workerId = get("--worker-id")
  const outDir = get("--out-dir")
  if (workerId.trim().length === 0) throw new Error("--worker-id zorunlu (boşluk olamaz)")
  if (outDir.length === 0) throw new Error("--out-dir zorunlu")
  const kuyrukRaw = get("--kuyruk").trim() || "gercek"
  if (!(KUYRUK_DEGERLERI as readonly string[]).includes(kuyrukRaw)) {
    throw new Error("--kuyruk yalnız gercek|test|hepsi olabilir")
  }
  return {
    workerId,
    limit: Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 4,
    concurrency:
      Number.isFinite(concurrency) && concurrency > 0 ? Math.floor(concurrency) : 2,
    outDir,
    pollMs: Number.isFinite(pollMs) && pollMs > 0 ? pollMs : 5000,
    once: argv.includes("--once"),
    bin: get("--bin"),
    kuyruk: kuyrukRaw as Args["kuyruk"],
  }
}

function requireEnvironmentVariable(name: string): string {
  const value = process.env[name]
  if (value === undefined || value.trim().length === 0) {
    throw new Error(`Required environment variable is missing: ${name}`)
  }
  return value
}

function createWorkerClient(): SupabaseClient {
  return createClient(
    requireEnvironmentVariable("NEXT_PUBLIC_SUPABASE_URL"),
    requireEnvironmentVariable("SUPABASE_SERVICE_ROLE_KEY"),
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    }
  )
}

type RpcResult = { data: unknown; error: { message: string } | null }

async function callRpc(
  client: SupabaseClient,
  functionName: string,
  args: Record<string, unknown>
): Promise<RpcResult> {
  const rpc = client.rpc.bind(client) as unknown as (
    name: string,
    payload: Record<string, unknown>
  ) => Promise<RpcResult>
  return rpc(functionName, args)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function mask(message: string): string {
  return message.length > 160 ? `${message.slice(0, 160)}…` : message
}

/** Sınırlı eşzamanlılıkla görevleri işler. */
async function runWithConcurrency(
  tasks: BulkClaimedTask[],
  concurrency: number,
  handler: (task: BulkClaimedTask) => Promise<void>
): Promise<void> {
  let cursor = 0
  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
    while (cursor < tasks.length) {
      const index = cursor
      cursor += 1
      const task = tasks[index]
      if (task === undefined) break
      await handler(task)
    }
  })
  await Promise.all(workers)
}

// ---------------------------------------------------------------------------
// Kanonik kazanım kodları (müfredat kapısının kural kitabı)
// ---------------------------------------------------------------------------

interface CanonicalOutcome {
  id: string
  code: string
  text: string
  topicId: string | null
  subtopicId: string | null
  gradeLevel: number | null
}

/** Sınıf aralığı: pilot çalışmada kullanılan 9-12 bandı. */
const GRADE_MIN = 9
const GRADE_MAX = 12

const outcomeCache = new Map<string, CanonicalOutcome[]>()

async function loadCanonicalOutcomes(
  client: SupabaseClient,
  curriculumVersionId: string | null,
  subjectId: string | null
): Promise<CanonicalOutcome[]> {
  const cacheKey = `${curriculumVersionId ?? "-"}:${subjectId ?? "-"}`
  const cached = outcomeCache.get(cacheKey)
  if (cached !== undefined) return cached

  const { data, error } = await callRpc(client, "get_canonical_outcome_codes", {
    p_curriculum_version_id: curriculumVersionId,
    p_subject_id: subjectId,
    p_min_grade: GRADE_MIN,
    p_max_grade: GRADE_MAX,
  })
  if (error) {
    throw new Error(`get_canonical_outcome_codes başarısız: ${mask(error.message)}`)
  }

  const outcomes: CanonicalOutcome[] = []
  if (Array.isArray(data)) {
    for (const entry of data) {
      if (typeof entry !== "object" || entry === null) continue
      const record = entry as Record<string, unknown>
      const id = typeof record.id === "string" ? record.id : null
      const code = typeof record.code === "string" ? record.code : null
      const text = typeof record.text === "string" ? record.text : null
      if (id === null || code === null) continue
      const gradeRaw = record.grade_level
      const gradeLevel =
        typeof gradeRaw === "number" && Number.isInteger(gradeRaw)
          ? gradeRaw
          : null
      outcomes.push({
        id,
        code,
        text: text ?? "",
        topicId: typeof record.topic_id === "string" ? record.topic_id : null,
        subtopicId:
          typeof record.subtopic_id === "string" ? record.subtopic_id : null,
        gradeLevel,
      })
    }
  }
  outcomeCache.set(cacheKey, outcomes)
  return outcomes
}

// ---------------------------------------------------------------------------
// Görev işleme
// ---------------------------------------------------------------------------

async function completeTask(
  client: SupabaseClient,
  workerId: string,
  taskId: string,
  status: "completed" | "failed" | "skipped",
  errorCode: string | null,
  errorMessage: string | null
): Promise<void> {
  // QV-02a: p_worker_id sahiplik kanıtıdır (migration 152 guard'ı).
  // Süresi geçmiş kiralamanın gecikmiş tamamlaması DB'de 'ignored' döner;
  // yeni işçinin sahiplendiği görev bozulmaz.
  const { data, error } = await callRpc(client, "complete_bulk_gate_task", {
    p_task_id: taskId,
    p_status: status,
    p_error_code: errorCode,
    p_error_message: errorMessage,
    p_worker_id: workerId,
  })
  if (error) {
    console.error(`complete_bulk_gate_task hatası: ${mask(error.message)}`)
    return
  }
  if (
    typeof data === "object" &&
    data !== null &&
    "ignored" in (data as Record<string, unknown>)
  ) {
    console.error(
      `complete_bulk_gate_task YOKSAYILDI (${mask(String((data as Record<string, unknown>).ignored))}) — kiralama sahibi değişmiş olabilir; sonuç DB guard'ı tarafından reddedildi.`
    )
  }
}

/**
 * R12 — Otomatik düzeltme kancası (yalnız answer/quality kapıları).
 * Tüm güvenlik koşulları sunucu tarafındadır (migration 193
 * bulk_gate_otomatik_duzeltme): iki bağımsız kanıt (solver konsensüsü /
 * iki kör gözlemcinin BİREBİR aynı düzeltme önerisi) + deterministik
 * yazım-güvenlik kapısı olmadan DB hiçbir içeriği değiştirmez. Bu istemci
 * yalnız tetikler; EN İYİ ÇABA'dır — hata görevi düşürmez, görev zaten
 * tamamlanmıştır ve düzeltme sonraki görevde yeniden denenir.
 */
async function runAutoFix(
  client: SupabaseClient,
  tag: string,
  stagingId: string,
  gate: string
): Promise<void> {
  if (gate !== "answer" && gate !== "quality") return
  try {
    const { data, error } = await callRpc(client, "bulk_gate_otomatik_duzeltme", {
      p_staging_question_id: stagingId,
      p_gate: gate,
    })
    if (error) {
      console.error(`${tag} otomatik-düzeltme çağrı hatası: ${mask(error.message)}`)
      return
    }
    const durum =
      typeof data === "object" && data !== null
        ? String((data as Record<string, unknown>).durum ?? "?")
        : "?"
    if (durum === "uygulandi") {
      console.log(`${tag} OTOMATİK DÜZELTME uygulandı: ${mask(JSON.stringify(data))}`)
    } else if (durum !== "kosul-yok") {
      console.log(`${tag} otomatik-düzeltme: ${durum}`)
    }
  } catch (error) {
    console.error(
      `${tag} otomatik-düzeltme beklenmedik hata: ${mask(error instanceof Error ? error.message : String(error))}`
    )
  }
}

async function requeueTask(
  client: SupabaseClient,
  workerId: string,
  taskId: string,
  errorCode: string,
  errorMessage: string
): Promise<void> {
  const { data, error } = await callRpc(client, "requeue_bulk_gate_task", {
    p_task_id: taskId,
    p_error_code: errorCode,
    p_error_message: errorMessage,
    p_worker_id: workerId,
  })
  if (error) {
    console.error(`requeue_bulk_gate_task hatası: ${mask(error.message)}`)
    return
  }
  if (
    typeof data === "object" &&
    data !== null &&
    "ignored" in (data as Record<string, unknown>)
  ) {
    console.error(
      `requeue_bulk_gate_task YOKSAYILDI (${mask(String((data as Record<string, unknown>).ignored))}) — kiralama sahibi değişmiş olabilir.`
    )
  }
}

async function processTask(
  client: SupabaseClient,
  args: Args,
  task: BulkClaimedTask
): Promise<void> {
  const tag = `#${task.candidate_position} ${task.gate_key}/${task.gate_role}`

  // [2/5] İçerik karşılaştırması — fail-closed.
  const changed = compareContentSnapshots(
    task.content_snapshot,
    task.current_snapshot
  )
  if (changed.length > 0) {
    await completeTask(
      client,
      args.workerId,
      task.task_id,
      "failed",
      "content_changed",
      `Plan anından sonra içerik değişti: ${changed.join(", ")}`
    )
    console.error(`${tag} içerik değişti — model çağrısı YAPILMADI.`)
    return
  }

  // [3/5] Kör bağlam + istem.
  let context: GateBlindContext = buildBulkBlindContext(task)
  let outcomeMap: OutcomeMap | null = null
  if (task.gate_key === "curriculum") {
    const outcomes = await loadCanonicalOutcomes(
      client,
      task.blind_context.curriculumVersionId,
      task.blind_context.subjectId
    )
    context = {
      ...context,
      canonicalOutcomeCodes: outcomes.map((entry) => ({
        code: entry.code,
        text: entry.text,
      })),
      gradeRange: { min: GRADE_MIN, max: GRADE_MAX },
    }
    outcomeMap = parseOutcomeMap(
      outcomes.map((entry) => ({
        code: entry.code,
        outcome_id: entry.id,
        topic_id: entry.topicId,
        subtopic_id: entry.subtopicId,
        grade_level: entry.gradeLevel,
      }))
    )

    // TDE kimlik sözleşmesi: aynı çatı kod birden fazla temada tekrar
    // EDEBİLİR; kısmi yüklemede tek girdili çatı kodu bile kapsam
    // doğrulamasından kaçamaz. Guard: çatı deseni VEYA çok-girdili her
    // kod, adayın kapsamıyla (sınıf + tema) TEK satıra çözümlenemiyorsa
    // model çağrısı yapılmaz; ilk görüleni sessizce seçmek yasaktır.
    const scope = {
      gradeLevel: task.blind_context.gradeLevel,
      topicId: task.blind_context.topicId,
    }
    const denetlenecekKodlar = [...(outcomeMap as OutcomeMap).keys()].filter(
      (code) =>
        (outcomeMap as OutcomeMap).ambiguousCodes.has(code) || catiKoduMu(code)
    )
    const unresolved = denetlenecekKodlar.filter(
      (code) =>
        resolveOutcomeDetailed(outcomeMap as OutcomeMap, code, scope).status !== "resolved"
    )
    if (unresolved.length > 0) {
      const message = `Kazanım kimliği kapsamla çözümlenemedi: ${unresolved.join(", ")} (tema bağlamı gerekli)`
      await completeTask(
        client,
        args.workerId,
        task.task_id,
        "failed",
        "outcome_scope_required",
        message
      )
      console.error(`${tag} ${message} — model çağrısı YAPILMADI.`)
      return
    }
  }

  const prompt =
    task.gate_key === "answer"
      ? buildSolvePrompt(context)
      : task.gate_key === "curriculum"
        ? buildCurriculumPrompt(context)
        : buildQualityPrompt(context)
  const promptSha = createHash("sha256").update(prompt).digest("hex")
  const promptFile = join(
    args.outDir,
    `${task.candidate_position}-${task.gate_key}-${task.gate_role}-istem.txt`
  )
  writeFileSync(promptFile, prompt, { mode: 0o600 })

  // [4/5] Gerçek model çağrısı (tek deneme/görev; hata DB düzeyinde geri çekilir).
  let channelResult: Awaited<
    ReturnType<OpenCodeCliChannel["request"]>
  > | null = null
  let callError: string | null = null
  try {
    const channel = new OpenCodeCliChannel({
      model: task.model,
      bin: args.bin && args.bin.length > 0 ? args.bin : undefined,
    })
    channelResult = await channel.request(prompt)
  } catch (error) {
    callError = error instanceof Error ? error.message : String(error)
  }

  if (channelResult === null) {
    const decision = decideTaskFailure({
      errorCode: "model_call_failed",
      errorMessage: mask(callError ?? "bilinmeyen hata"),
      attemptCount: task.attempt_count,
    })
    if (decision.action === "requeue") {
      await requeueTask(
        client,
        args.workerId,
        task.task_id,
        decision.errorCode,
        decision.errorMessage
      )
      console.error(`${tag} model çağrısı başarısız — kuyruğa alındı (${task.attempt_count}/3).`)
    } else {
      await completeTask(
        client,
        args.workerId,
        task.task_id,
        "failed",
        decision.errorCode,
        decision.errorMessage
      )
      console.error(`${tag} model çağrısı başarısız — deneme hakkı doldu.`)
    }
    return
  }

  // Sözleşme doğrulama + gönderim parametre derleme.
  let submitParams: GateCliSubmitParams
  const roleNumber = taskRoleNumber(task)
  if (task.gate_key === "answer") {
    const parsed = parseSolveReply(channelResult.text)
    if (!parsed.ok) {
      await completeTask(
        client,
        args.workerId,
        task.task_id,
        "failed",
        "invalid_reply",
        `Model yanıtı sözleşmeye uymadı: ${parsed.error}`
      )
      console.error(`${tag} geçersiz yanıt (${parsed.error}) — AKTARIM YAPILMADI.`)
      return
    }
    submitParams = buildAnswerSubmitParams({
      runId: task.gate_run_id ?? "",
      solverNumber: roleNumber,
      reply: parsed.value,
      model: task.model,
      channel: {
        sessionId: channelResult.sessionId,
        inputTokens: channelResult.inputTokens,
        outputTokens: channelResult.outputTokens,
        promptSha256Hex: promptSha,
      },
    })
  } else if (task.gate_key === "curriculum") {
    const map = outcomeMap
    if (map === null) {
      await completeTask(
        client,
        args.workerId,
        task.task_id,
        "failed",
        "outcome_map_missing",
        "Kanonik kazanım haritası yüklenemedi."
      )
      console.error(`${tag} kazanım haritası yok — AKTARIM YAPILMADI.`)
      return
    }
    const parsed = parseCurriculumReply(
      channelResult.text,
      new Set(map.keys()),
      { min: GRADE_MIN, max: GRADE_MAX }
    )
    if (!parsed.ok) {
      await completeTask(
        client,
        args.workerId,
        task.task_id,
        "failed",
        "invalid_reply",
        `Müfredat yanıtı sözleşmeye uymadı: ${parsed.error}`
      )
      console.error(`${tag} geçersiz müfredat yanıtı (${parsed.error}) — AKTARIM YAPILMADI.`)
      return
    }
    const resolution = resolveOutcomeDetailed(map, parsed.value.outcomeCode, {
      gradeLevel: parsed.value.gradeLevel,
      topicId: task.blind_context.topicId,
    })
    if (resolution.status !== "resolved") {
      const detail =
        resolution.status === "not_found"
          ? "kod haritada yok"
          : resolution.status === "scope_mismatch"
            ? "kod adayın sınıf/tema kapsamında yok"
            : `kod ${resolution.candidates} satıra çıkıyor (tema bağlamı gerekli)`
      await completeTask(
        client,
        args.workerId,
        task.task_id,
        "failed",
        "outcome_identity_unresolved",
        `Kazanım kimliği çözümlenemedi (${parsed.value.outcomeCode}): ${detail}`
      )
      console.error(`${tag} kazanım kimliği çözümlenemedi (${detail}) — AKTARIM YAPILMADI.`)
      return
    }
    submitParams = buildCurriculumSubmitParams({
      runId: task.gate_run_id ?? "",
      reviewerNumber: roleNumber,
      subjectId: task.blind_context.subjectId ?? "",
      topicId: resolution.outcome.topicId,
      subtopicId: resolution.outcome.subtopicId,
      outcomeId: resolution.outcome.outcomeId,
      reply: parsed.value,
      model: task.model,
      channel: {
        sessionId: channelResult.sessionId,
        inputTokens: channelResult.inputTokens,
        outputTokens: channelResult.outputTokens,
        promptSha256Hex: promptSha,
      },
    })
  } else {
    const parsed = parseQualityReply(channelResult.text)
    if (!parsed.ok) {
      await completeTask(
        client,
        args.workerId,
        task.task_id,
        "failed",
        "invalid_reply",
        `Kalite yanıtı sözleşmeye uymadı: ${parsed.error}`
      )
      console.error(`${tag} geçersiz kalite yanıtı (${parsed.error}) — AKTARIM YAPILMADI.`)
      return
    }
    submitParams = buildQualitySubmitParams({
      runId: task.gate_run_id ?? "",
      reviewerNumber: roleNumber,
      reply: parsed.value,
      model: task.model,
      channel: {
        sessionId: channelResult.sessionId,
        inputTokens: channelResult.inputTokens,
        outputTokens: channelResult.outputTokens,
        promptSha256Hex: promptSha,
      },
    })
  }

  // [5/5] RPC gönderimi.
  const { functionName, args: rpcArgs } = toGateRpcArgs(submitParams)
  // 190 — sunucu tarafı içerik/görev fensi: görev kimliği gönderilir;
  // RPC anlık içeriği görev planıyla atomik karşılaştırır.
  rpcArgs.p_task_id = task.task_id
  const { error: submitError } = await callRpc(client, functionName, rpcArgs)
  if (submitError) {
    const message = submitError.message
    // "already" = idempotent başarı: sonuç önceki denemede zaten kayıtlı.
    // Teknik hata saymak kayıtlı gerçek sonuçla çelişir (veri bütünlüğü).
    if (isDuplicateSubmitGuard(message)) {
      await completeTask(
        client,
        args.workerId,
        task.task_id,
        "completed",
        "duplicate_submit_idempotent",
        "Mükerrer gönderim guard'ı: sonuç önceden kaydedilmişti; kayıt korundu."
      )
      console.log(`${tag} sonuç önceden kayıtlı — idempotent tamamlandı.`)
      await runAutoFix(client, tag, task.staging_question_id, task.gate_key)
      return
    }
    // 190 — içerik/görev fensi: model çağrısı sırasında içerik değiştiyse
    // veya görev fenslemede düştüyse sonuç YAZILMAMIŞTIR. Retry anlamsız:
    // 135 onarımı taze anlık görüntüyle yeni görev üretir.
    if (/content_changed|bulk_gorev_/.test(message)) {
      await completeTask(
        client,
        args.workerId,
        task.task_id,
        "failed",
        "content_changed",
        `Sunucu fensi: ${mask(message)}`
      )
      console.error(`${tag} sunucu fensi — sonuç YAZILMADI (içerik değişmiş olabilir).`)
      return
    }
    const decision = decideTaskFailure({
      errorCode: "submit_rejected",
      errorMessage: mask(message),
      attemptCount: task.attempt_count,
    })
    if (decision.action === "requeue") {
      await requeueTask(
        client,
        args.workerId,
        task.task_id,
        decision.errorCode,
        decision.errorMessage
      )
      console.error(`${tag} gönderim reddedildi — kuyruğa alındı (${task.attempt_count}/3).`)
    } else {
      await completeTask(
        client,
        args.workerId,
        task.task_id,
        "failed",
        decision.errorCode,
        decision.errorMessage
      )
      console.error(`${tag} gönderim reddedildi — deneme hakkı doldu.`)
    }
    return
  }

  await completeTask(client, args.workerId, task.task_id, "completed", null, null)
  await runAutoFix(client, tag, task.staging_question_id, task.gate_key)

  const evidenceFile = join(
    args.outDir,
    `${task.candidate_position}-${task.gate_key}-${task.gate_role}-kanit.json`
  )
  writeFileSync(
    evidenceFile,
    JSON.stringify(
      {
        task_id: task.task_id,
        staging_question_id: task.staging_question_id,
        candidate_position: task.candidate_position,
        gate_key: task.gate_key,
        gate_role: task.gate_role,
        gate_run_id: task.gate_run_id,
        model: task.model,
        prompt_sha256: promptSha,
        cli_session_id: channelResult.sessionId,
        tokens: {
          input: channelResult.inputTokens,
          output: channelResult.outputTokens,
        },
      },
      null,
      2
    ),
    { mode: 0o600 }
  )
  console.log(`${tag} tamamlandı (sha256=${promptSha.slice(0, 12)}…)`)
}

// ---------------------------------------------------------------------------
// Ana döngü
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const args = readArgs(process.argv.slice(2))
  mkdirSync(args.outDir, { recursive: true })

  const client = createWorkerClient()

  // AK-QV-03B-PRE: döngü claim-loop.ts'ye taşındı — --once modunda claim
  // hatası artık sonsuz yoklama değil, log + çıkış kodu 1 üretir.
  const exitCode = await runClaimLoop({
    once: args.once,
    pollMs: args.pollMs,
    claim: async () => {
      const { data, error } = await callRpc(client, "claim_bulk_gate_tasks", {
        p_worker_id: args.workerId,
        p_limit: args.limit,
        p_lease_seconds: 600,
        p_kuyruk: args.kuyruk,
      })
      return { data, error: error ? mask(error.message) : null }
    },
    handleTasks: async (tasks) => {
      console.log(`${tasks.length} görev alındı; eşzamanlılık=${args.concurrency}`)
      await runWithConcurrency(tasks, args.concurrency, async (task) => {
        try {
          await processTask(client, args, task)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          console.error(`görev hatası: ${mask(message)}`)
          await completeTask(
            client,
            args.workerId,
            task.task_id,
            "failed",
            "worker_error",
            mask(message)
          )
        }
      })
    },
    sleep,
    log: (message) => console.log(message),
    logError: (message) => console.error(message),
  })

  if (exitCode !== 0) process.exitCode = exitCode
}

main().catch((error) => {
  console.error(mask(error instanceof Error ? error.message : String(error)))
  process.exitCode = 1
})

