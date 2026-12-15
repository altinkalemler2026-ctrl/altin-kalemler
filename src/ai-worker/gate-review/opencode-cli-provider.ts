/**
 * WP-09 — Gerçek model kanalı: yerel OpenCode CLI adaptörü.
 *
 * ÖNEMLİ SIR KURALI:
 * - Bu adaptör OpenCode CLI'ının KENDİ oturum yetkisini kullanır
 *   (`opencode run`). Kimlik bilgisi deposu ASLA kazınmaz; API anahtarı
 *   okunmaz, kopyalanmaz, loglanmaz. Anahtar CLI sürecinde kalır.
 * - Böylece "OpenCode'un model bağlantısı" ayrı bir çalışma kanalına
 *   bağlanır; ancak bu, UYGULAMA worker entegrasyonu kanıtı DEĞİLDİR.
 *   Uygulama düzeyinde üretim entegrasyonu ayrı bir API anahtarı/_sağlayıcı
 *   sözleşmesi isteyen bağımsız bir iştir (bkz. run-gate-work docstring).
 *
 * Çağrı yöntemi: `opencode run --model <id> --format json` + istem STDIN
 * üzerinden (shell argümanı değil) — uzun metin ve tırnak kaçış risksi yok.
 * Yanıt: NDJSON akışı; son "text" parçası model yanıtıdır.
 */

import { spawnSync } from "node:child_process"

export interface GateChannelResult {
  text: string
  sessionId: string
  inputTokens: number
  outputTokens: number
}

export interface GateChannel {
  request(prompt: string): Promise<GateChannelResult>
}

interface CliStreamEntry {
  type?: string
  part?: {
    type?: string
    text?: string
    sessionID?: string
  }
  tokens?: { input?: number; output?: number }
}

function defaultOpencodeBin(): string {
  // Sır değil; CLI çalıştırılabilir dosyasının yolu. Ortamla değiştirilebilir.
  return process.env["OPENCODE_BIN"] ?? ""
}

export class OpenCodeCliChannel implements GateChannel {
  private readonly bin: string
  private readonly model: string
  private readonly timeoutSeconds: number

  constructor(options: { model: string; bin?: string; timeoutSeconds?: number }) {
    this.bin = options.bin ?? defaultOpencodeBin()
    this.model = options.model
    this.timeoutSeconds = options.timeoutSeconds ?? 120
  }

  isConfigured(): boolean {
    return this.bin.length > 0
  }

  async request(prompt: string): Promise<GateChannelResult> {
    if (!this.isConfigured()) {
      throw new Error("OPENCODE_BIN tanımlı değil; kanal kurulamadı.")
    }

    // NÖTR ÇALIŞMA DİZİNİ: CLI agent bağlamında hiçbir proje/repo dosyası
    // görünmesin (bağımsızlık ve veri ayrımı koruması). OPENCODE_GATE_CWD
    // ile değiştirilebilir; varsayılan /tmp.
    const neutralCwd = process.env["OPENCODE_GATE_CWD"] ?? "/tmp"

    const result = spawnSync(
      this.bin,
      ["run", "--model", this.model, "--format", "json"],
      {
        input: prompt,
        timeout: this.timeoutSeconds * 1000,
        encoding: "utf8",
        maxBuffer: 8 * 1024 * 1024, // istem soru gövdesini içermez; yanıt küçük
        cwd: neutralCwd,
      }
    )

    if (result.error) {
      throw new Error(`opencode kanalı hatası: ${result.error.message}`)
    }
    if (result.status !== 0) {
      throw new Error(
        `opencode kanalı sıfır olmayan çıkış kodu: ${result.status}`
      )
    }

    return parseCliStream(result.stdout ?? "")
  }
}

export function parseCliStream(stdout: string): GateChannelResult {
  let sessionId = ""
  let text = ""
  let inputTokens = 0
  let outputTokens = 0

  for (const line of stdout.split("\n")) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    let entry: CliStreamEntry
    try {
      entry = JSON.parse(trimmed) as CliStreamEntry
    } catch {
      continue
    }
    if (entry.part?.sessionID) sessionId = entry.part.sessionID
    if (entry.part?.type === "text" && typeof entry.part.text === "string") {
      text = entry.part.text
    }
    // Adım sonu: token sayımı hem üst düzeyde hem part içinde olabilir.
    if (entry.type === "step_finish" && typeof entry.tokens === "object") {
      if (typeof entry.tokens.input === "number") inputTokens = entry.tokens.input
      if (typeof entry.tokens.output === "number") outputTokens = entry.tokens.output
    }
    if (typeof entry.part === "object" && entry.part !== null && "tokens" in entry.part) {
      const partTokens = (entry.part as { tokens?: { input?: number; output?: number } }).tokens
      if (partTokens && typeof partTokens.input === "number") inputTokens = partTokens.input
      if (partTokens && typeof partTokens.output === "number") outputTokens = partTokens.output
    }
  }

  if (text.length === 0) {
    throw new Error("opencode kanalı boyanıt döndürmedi (metin parçası yok).")
  }
  return { text, sessionId, inputTokens, outputTokens }
}
