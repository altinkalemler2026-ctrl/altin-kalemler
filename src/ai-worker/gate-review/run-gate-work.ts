/**
 * WP-09 — Kapı iş koşum adımı (tek adım = tek süreç; mevcut run-once desenine uyum).
 *
 * Kullanım:
 *   npx tsx src/ai-worker/gate-review/run-gate-work.ts \
 *     --gate answer|curriculum|quality \
 *     --run-id <uuid> --staging-id <uuid> \
 *     --solver-or-reviewer 1|2 \
 *     --payload <kör-bağlam.json> \
 *     --model opencode-go/glm-5.3-flash \
 *     --out-dir <çıktı dizini>
 *
 * AYRI DURUMLAR (kullanıcı sözleşmesi):
 *   [1/4] bağlam okundu (kör allowlist; üretici önerileri yok)
 *   [2/4] istem kuruldu (prompt_sha256 kaydedilir; soru gövdesi loglanmaz)
 *   [3/4] gerçek model çağrısı (OpenCode CLI; kimlik deposu kazılmaz)
 *   [4/4] sözleşme doğrulama + gönderim (imzaya birebir; değerler YALNIZ
 *         gerçek model yanıtından derlenir — uydurma yok)
 *
 * Kontrollü tekrar: aynı hata için en fazla 3 deneme; üçüncüde BLOCKED
 * kaydı çıkar, başarı durumu SAYILMAZ. Mükerrer gönderim RPC "already
 * exists" guard'ıyla engellenir ve açıkça raporlanır.
 *
 * BAĞIMSIZLIK NOTU (dürüst): iki çağrı aynı modelden geçebilir; aynı model
 * bağımsızlık kanıtı değildir. Bu sınırlı destek şu sebeplerle seçilir:
 * ücretsiz modelle aday gövdesi aktarımı veri kuralı gereği yapılmaz.
 * Tam bağımsızlık panelde INSAN ikinci çözücü/gözden geçiren gönderimiyle
 * (04/36 panellerinde ayrı form) sağlanabilir; kapı sonucuna insan
 * DecisionPanel kararı da ayrıca engeldir.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs"
import { createHash } from "node:crypto"
import { join } from "node:path"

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
import { OpenCodeCliChannel, parseCliStream } from "./opencode-cli-provider.ts"
import {
  buildAnswerSubmitParams,
  buildCurriculumSubmitParams,
  buildQualitySubmitParams,
  renderSubmitSql,
} from "./gate-submitter.ts"
import {
  parseOutcomeMap,
  resolveOutcomeDetailed,
} from "./outcome-map.ts"

interface Args {
  gate: "answer" | "curriculum" | "quality"
  runId: string
  stagingId: string
  reviewerNumber: 1 | 2
  payloadFile: string
  model: string
  outDir: string
  subjectId?: string
  outcomeMapFile?: string
  topicId?: string
  subtopicId?: string
  bin?: string
}

function readArgs(argv: readonly string[]): Args {
  const get = (key: string): string => {
    const index = argv.indexOf(key)
    return index >= 0 ? argv[index + 1] ?? "" : ""
  }
  const gate = get("--gate") as Args["gate"]
  if (gate !== "answer" && gate !== "curriculum" && gate !== "quality") {
    throw new Error("--gate answer|curriculum|quality zorunlu")
  }
  const reviewer = Number(get("--solver-or-reviewer"))
  if (reviewer !== 1 && reviewer !== 2) {
    throw new Error("--solver-or-reviewer 1|2 zorunlu")
  }
  const payloadFile = get("--payload")
  if (payloadFile.length === 0) throw new Error("--payload zorunlu")
  const model = get("--model")
  if (model.length === 0) throw new Error("--model zorunlu (örn. opencode-go/glm-5.3-flash)")
  const outDir = get("--out-dir")
  if (outDir.length === 0) throw new Error("--out-dir zorunlu")
  if (gate === "curriculum" && get("--subject-id").length === 0) {
    throw new Error("curriculum için --subject-id zorunlu")
  }
  return {
    gate,
    runId: get("--run-id"),
    stagingId: get("--staging-id"),
    reviewerNumber: reviewer as 1 | 2,
    payloadFile,
    model,
    outDir,
    subjectId: get("--subject-id"),
    outcomeMapFile: get("--outcome-map"),
    // Konu/alt-konu seçilen kanonik kazanımın DB satırından türetilmelidir
    // (uydurma yok). Tekil koşumda bunu açıkça geçmek mümkündür; verilmezse
    // gönderimde NULL taşınır (eski davranış) — toplu koşum (bulk) bu
    // değeri DOĞRULANMIŞ DB kaydından kendisi türetir.
    topicId: get("--topic-id") || undefined,
    subtopicId: get("--subtopic-id") || undefined,
    bin: get("--bin"),
  }
}

const MAX_CONTROLLED_ATTEMPTS = 3

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function main(): Promise<void> {
  const args = readArgs(process.argv.slice(2))
  for (const id of [args.runId, args.stagingId]) {
    if (!UUID_RE.test(id)) throw new Error(`Geçersiz uuid argümanı: maskelenmiş`)
  }
  if (!existsSync(args.payloadFile)) throw new Error("payload dosyası yok")

  // [1/4] Kör bağlam — payload dosyası yalnız allowlist alanlarını içerir.
  const payload = JSON.parse(readFileSync(args.payloadFile, "utf8")) as GateBlindContext
  console.log(`[1/4] bağlam okundu: gate=${args.gate} id=${payload.clientQuestionId ?? args.stagingId}`)

  mkdirSync(args.outDir, { recursive: true })
  const promptFile = join(args.outDir, `${args.gate}-n${args.reviewerNumber}-istem.txt`)

  // [2/4] İstem kurulumu — prompt_sha256 izlenebilir; gövde loglanmaz.
  const prompt =
    args.gate === "answer"
      ? buildSolvePrompt(payload)
      : args.gate === "curriculum"
        ? buildCurriculumPrompt(payload)
        : buildQualityPrompt(payload)
  const promptSha = createHash("sha256").update(prompt).digest("hex")
  writeFileSync(promptFile, prompt, { mode: 0o600 })
  console.log(`[2/4] istem kuruldu: sha256=${promptSha.slice(0, 12)}… (dosya: ${promptFile}, gövde loglanmadı)`)

  // [3/4] Gerçek model çağrısı — ≤3 kontrollü deneme; ayrı oturum; kör.
  let channelResult: ReturnType<typeof parseCliStream> | null = null
  let lastError: string | null = null
  for (let attempt = 1; attempt <= MAX_CONTROLLED_ATTEMPTS; attempt++) {
    console.log(`[3/4] model çağrısı deneme ${attempt}/${MAX_CONTROLLED_ATTEMPTS} model=${args.model}`)
    try {
      const channel = new OpenCodeCliChannel({
        model: args.model,
        bin: args.bin && args.bin.length > 0 ? args.bin : undefined,
      })
      channelResult = await channel.request(prompt)
      lastError = null
      break
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
      console.error(`[3/4] çağrı hatası: ${maskLength(lastError)}`)
    }
  }
  if (channelResult === null) {
    console.error(`BLOCKED: ${MAX_CONTROLLED_ATTEMPTS} denemede yanıt alınamadı — son hata: ${maskLength(lastError ?? "?")}`)
    process.exitCode = 2
    return
  }

  // [4/4] Sözleşme doğrulama + gönderim parametre derleme (SQL render).
  // Geçersiz/eksik yanıt İSTİMDEKİ İSTENMİŞ ŞEKİL'DE kaydedilir (teslimde
  // önlem: hatalı yanıtı başarı saymama + betimlenebilir engel kanıtı).
  const persistInvalidReply = (): void => {
    writeFileSync(
      join(args.outDir, `${args.gate}-n${args.reviewerNumber}-gecersiz-yanit.json`),
      JSON.stringify({ reply_text: channelResult?.text.slice(0, 2000), prompt_sha256: promptSha, model: args.model, session_id: channelResult?.sessionId }, null, 2),
      { mode: 0o600 }
    )
  }
  let submitParams: GateCliSubmitParams
  if (args.gate === "answer") {
    const parsed = parseSolveReply(channelResult.text)
    if (!parsed.ok) {
      persistInvalidReply()
      console.error(`BLOCKED: model yanıtı sözleşmeye uymadı (${parsed.error}); AKTARIM YAPILMADI.`)
      process.exitCode = 3
      return
    }
    submitParams = buildAnswerSubmitParams({
      runId: args.runId,
      solverNumber: args.reviewerNumber as 1 | 2,
      reply: parsed.value,
      model: args.model,
      channel: { ...channelResult, promptSha256Hex: promptSha },
    })
  } else if (args.gate === "curriculum") {
    // Kazanım haritası iki form destekler: Record<code, uuid> veya
    // [{code, uuid?, outcome_id?, topic_id?, subtopic_id?}] (DB
    // get_canonical_outcome_codes çıktısı). Seçilen kazanımın
    // konu/alt-konu değeri haritadaki DOĞRULANMIŞ DB kaydından
    // türetilir (uydurma yok); haritada yoksa açık girdi (--topic-id/
    // --subtopic-id), o da yoksa NULL taşınır.
    const rawMap = args.outcomeMapFile
      ? (JSON.parse(readFileSync(args.outcomeMapFile, "utf8")) as unknown)
      : {}
    const map = parseOutcomeMap(rawMap)
    const known = new Set(map.keys())
    const parsed = parseCurriculumReply(channelResult.text, known, { min: 9, max: 12 })
    if (!parsed.ok) {
      persistInvalidReply()
      console.error(`BLOCKED: müfredat yanıtı sözleşmeye uymadı (${parsed.error}); AKTARIM YAPILMADI.`)
      process.exitCode = 3
      return
    }
    // TDE çatı kodları (ör. TDE1.1) birden fazla temada tekrar eder.
    // Kapsam (sınıf + tema) TEK satıra çözümlemiyorsa gönderim YAPILMAZ:
    // ilk görüleni sessizce seçmek yasaktır (fail-closed).
    const resolution = resolveOutcomeDetailed(map, parsed.value.outcomeCode, {
      gradeLevel: parsed.value.gradeLevel,
      topicId: args.topicId ?? null,
    })
    if (resolution.status !== "resolved") {
      persistInvalidReply()
      const detail =
        resolution.status === "not_found"
          ? "kod haritada yok"
          : resolution.status === "scope_mismatch"
            ? "kod verilen sınıf/tema kapsamında yok"
            : `kod ${resolution.candidates} tema/sınıf satırına çıkıyor (tema bağlamı gerekli)`
      console.error(
        `BLOCKED: kazanım kimliği çözümlenemedi (${parsed.value.outcomeCode}): ${detail}; AKTARIM YAPILMADI.`
      )
      process.exitCode = 4
      return
    }
    const outcome = resolution.outcome
    submitParams = buildCurriculumSubmitParams({
      runId: args.runId,
      reviewerNumber: args.reviewerNumber as 1 | 2,
      subjectId: args.subjectId ?? "",
      topicId: outcome.topicId ?? args.topicId ?? null,
      subtopicId: outcome.subtopicId ?? args.subtopicId ?? null,
      outcomeId: outcome.outcomeId ?? null,
      reply: parsed.value,
      model: args.model,
      channel: { ...channelResult, promptSha256Hex: promptSha },
    })
  } else {
    const parsed = parseQualityReply(channelResult.text)
    if (!parsed.ok) {
      persistInvalidReply()
      console.error(`BLOCKED: kalite yanıtı sözleşmeye uymadı (${parsed.error}); AKTARIM YAPILMADI.`)
      process.exitCode = 3
      return
    }
    submitParams = buildQualitySubmitParams({
      runId: args.runId,
      reviewerNumber: args.reviewerNumber as 1 | 2,
      reply: parsed.value,
      model: args.model,
      channel: { ...channelResult, promptSha256Hex: promptSha },
    })
  }

  const sql = renderSubmitSql(submitParams)
  const sqlFile = join(args.outDir, `${args.gate}-n${args.reviewerNumber}-submit.sql`)
  writeFileSync(sqlFile, sql, { mode: 0o600 })
  const summaryFile = join(args.outDir, `${args.gate}-n${args.reviewerNumber}-surec.json`)
  const summary = {
    gate: args.gate,
    reviewer_number: args.reviewerNumber,
    staging_id: args.stagingId,
    run_id: args.runId,
    model: args.model,
    prompt_sha256: promptSha,
    cli_session_id: channelResult.sessionId,
    tokens: { input: channelResult.inputTokens, output: channelResult.outputTokens },
    submit_sql_file: sqlFile,
  }
  writeFileSync(summaryFile, JSON.stringify(summary, null, 2), { mode: 0o600 })
  console.log(`[4/4] gönderim parametreleri derlendi → ${sqlFile}; süreç kaydı → ${summaryFile}`)
}

function maskLength(message: string): string {
  return message.length > 160 ? message.slice(0, 160) + "…" : message
}

main().catch((error) => {
  console.error(maskLength(error instanceof Error ? error.message : String(error)))
  process.exitCode = 1
})
