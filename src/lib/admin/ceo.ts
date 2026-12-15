/**
 * 170 — Yerel CEO (company agent) API istemcisi — sunucu tarafı yalnız.
 *
 * Panel → tek CEO ana görevi: talep onaylandığında burada bir issue (görev
 * kartı) AÇILIR, CEO ajanına atanır ve uyandırılır; görev kimliği talep
 * metadata'sına admin_attach_ceo_task RPC'si ile İDEMPOTENT yazılır (ikinci
 * çağrı mevcut görevi döner, yeni görev bağlamaz).
 *
 * Çalışan kalıp (faz05 kanıtı): ajan ÖNCE resume→ready; SONRA kart
 * create→assign→todo; SONRA wake. Görev içeriği karta gömülür.
 *
 * Kimlikler secret değildir (yerel tek makine); yine de env ile ezilebilir.
 * Erişilemezlik hâlinde throw değil {ok:false, reason} döner — talep detayı
 * GERÇEK durumu ve nedeni gösterir (operatör gereksinimi 3).
 */

const CEO_API_BASE_URL =
  process.env.CEO_API_BASE_URL ?? "http://127.0.0.1:3100";
const CEO_COMPANY_ID =
  process.env.CEO_COMPANY_ID ?? "0a12962c-0244-4e29-a5ee-345c4441ec96";
// Aktif yönetici (CEO) ajanı: QA'da CEO_AGENT_ID ile seçilir; ayar silinirse
// varsayılan ana CEO'ya dönülür. Kartın altına öğretmen görevini açacak ajan.
const CEO_AGENT_ID =
  process.env.CEO_AGENT_ID ?? "2a780c7e-c3ef-4c77-a002-63b633e94304";
const CEO_TEACHER_AGENT_ID =
  process.env.CEO_TEACHER_AGENT_ID ?? "6a8a73db-9f7a-4323-b2ab-611f87da6eb0";

const FETCH_TIMEOUT_MS = 8_000;

async function ceoFetch(path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${CEO_API_BASE_URL}${path}`, {
    ...init,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
}

/** CEO ajanını çalışır hâle getirir (resume). Hata mesajını veya null döner. */
async function ensureCeoReady(): Promise<string | null> {
  let agent: { status?: string };
  try {
    const res = await ceoFetch(`/api/agents/${CEO_AGENT_ID}`);
    if (!res.ok) return `CEO ajanı okunamadı (HTTP ${res.status}).`;
    agent = (await res.json()) as { status?: string };
  } catch (err) {
    return `CEO servisine ulaşılamadı (${CEO_API_BASE_URL}): ${(err as Error).message}`;
  }
  if (agent.status === "ready" || agent.status === "working") return null;
  try {
    const resume = await ceoFetch(`/api/agents/${CEO_AGENT_ID}/resume`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    if (!resume.ok) {
      return `CEO ajanı resume edilemedi (HTTP ${resume.status}, mevcut durum: ${agent.status ?? "bilinmiyor"}).`;
    }
    return null;
  } catch (err) {
    return `CEO resume isteği başarısız: ${(err as Error).message}`;
  }
}

export type CeoTaskBrief = {
  requestId: string;
  vaultCode: string;
  gradeLevel: number | null;
  subjectName: string | null;
  topicName: string | null;
  subtopicName: string | null;
  requestedQuantity: number;
  teacherName: string | null;
  planVersion: string | null;
  /** Plan satırındaki zorluk (easy|medium|hard) — devir sözleşmesi satırı. */
  difficulty: string | null;
  /** kazanım kodu (ör. MAT.9.1.4) — devir sözleşmesi satırı. */
  outcomeCode: string | null;
};

const ZORLUK_ETIKET: Record<string, string> = {
  easy: "Kolay",
  medium: "Orta",
  hard: "Zor",
};

export type CeoTaskResult =
  | { ok: true; taskId: string; taskKey: string | null }
  | { ok: false; reason: string };

/** Talep için TEK CEO ana görev kartını açar; görev kimliğini döner. */
export async function createCeoTaskForRequest(
  brief: CeoTaskBrief,
): Promise<CeoTaskResult> {
  const resumeError = await ensureCeoReady();
  if (resumeError) return { ok: false, reason: resumeError };

  const title = `Üretim talebi ${brief.requestId.slice(0, 8)} — ${brief.vaultCode} · ${brief.requestedQuantity} soru`;
  const description = [
    "ALTIN KALEMLER — ÜRETİM ANA GÖREVİ (panel 170 entegrasyonu)",
    "",
    `Talep kimliği: ${brief.requestId}`,
    `Kasa: ${brief.vaultCode}`,
    `Sınıf: ${brief.gradeLevel ?? "-"}`,
    `Ders: ${brief.subjectName ?? "-"}`,
    `Konu: ${brief.topicName ?? "-"}`,
    `Alt konu: ${brief.subtopicName ?? "-"}`,
    `Kazanım: ${brief.outcomeCode ?? "-"}`,
    `Zorluk: ${brief.difficulty ? (ZORLUK_ETIKET[brief.difficulty] ?? brief.difficulty) : "-"}`,
    `Plan sürümü: ${brief.planVersion ?? "-"}`,
    `İstenen adet: ${brief.requestedQuantity}`,
    `Görevli öğretmen: ${brief.teacherName ?? "Matematik Öğretmeni"}`,
    `Öğretmen ajan kimliği: ${CEO_TEACHER_AGENT_ID}`,
    "",
    "GÖREV: Bu talebi Matematik öğretmenine KENDİ KOŞUN içinde devret.",
    "Devir yolu (Paperclip destekli TEK yol): bu kartın ALTINA çocuk görev aç —",
    "POST /api/companies/.../issues { parentId: <bu kart>, assigneeAgentId:",
    "öğretmen ajan kimliği, status: todo } ve öğretmene giden açıklamada talep",
    "kimliğini birebir taşı. Öğretmen adedince özgün aday üretip mevcut",
    "aday-giriş (candidate intake) hattından yönetsin; adaylar aynı talep",
    "kimliğine bağlanarak denetim hattına dönsün.",
    "Bu kart dışında aynı talep için ikinci görev AÇMA (idempotent sözleşme);",
    "öğretmen görevini PANEL veya operatör açmaz, sen açarsın.",
    "Komut/API kanalın bu koşuda çalışmıyorsa devri ZORLAMA: son cevabına ve",
    "kart yorumuna 'devir bekliyor: öğretmen görevi açılamadı — neden: <teknik",
    "neden>' yaz; panel bu bekleyen adımı ve nedeni öğretmene devir adımı",
    "olarak gösterir.",
    "Sonuç: üretilen aday kimliklerini ve tamamlanma durumunu bu kartın",
    "yorumuna kaydet.",
  ].join("\n");

  try {
    const res = await ceoFetch(`/api/companies/${CEO_COMPANY_ID}/issues`, {
      method: "POST",
      body: JSON.stringify({
        title,
        description,
        assigneeAgentId: CEO_AGENT_ID,
        status: "todo",
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return {
        ok: false,
        reason: `CEO görev kartı oluşturulamadı (HTTP ${res.status}): ${body.slice(0, 200)}`,
      };
    }
    const issue = (await res.json()) as {
      id?: string;
      key?: string;
      identifier?: string;
    };
    if (!issue.id) {
      return { ok: false, reason: "CEO API görev kimliği döndürmedi." };
    }
    // Kalıp: karttan SONRA wake (ayrı idempotencyKey; hata kartı geçersiz kılmaz).
    await ceoFetch(`/api/agents/${CEO_AGENT_ID}/wakeup`, {
      method: "POST",
      body: JSON.stringify({
        idempotencyKey: `uretim-talep-${brief.requestId}`,
        reason: "Panel 170: yeni üretim ana görevi atandı.",
        // API enum'u timer|assignment|on_demand|automation — "panel" 400 dönüyordu.
        source: "on_demand",
      }),
    }).catch(() => undefined);

    return {
      ok: true,
      taskId: issue.id,
      taskKey: issue.key ?? issue.identifier ?? null,
    };
  } catch (err) {
    return {
      ok: false,
      reason: `CEO servisine ulaşılamadı (${CEO_API_BASE_URL}): ${(err as Error).message}`,
    };
  }
}

/** Bağlı görevin GERÇEK güncel durumu (talep detayı senkronu). */export type CeoTaskLive =
  | { ok: true; status: string; note: string | null }
  | { ok: false; reason: string };

export async function getCeoTaskLiveState(
  taskId: string,
): Promise<CeoTaskLive> {
  try {
    const res = await ceoFetch(`/api/issues/${taskId}`);
    if (!res.ok) {
      return {
        ok: false,
        reason: `CEO görevi sorgulanamadı (HTTP ${res.status}).`,
      };
    }
    const issue = (await res.json()) as {
      status?: string;
      completionNotes?: string | null;
    };
    // Gerekçe: kartın son yorumu (ör. sistem bloku "assignee not invokable").
    let note: string | null = issue.completionNotes ?? null;
    try {
      const cres = await ceoFetch(`/api/issues/${taskId}/comments`);
      if (cres.ok) {
        const comments = (await cres.json()) as Array<{ body?: string; createdAt?: string }>;
        // API yeni→eski sıralı döner; yine de zaman damgasından seç (sıra varsayımı yok).
        const newest = [...comments].sort((a, b) =>
          String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")),
        )[0];
        const last = newest?.body?.trim();
        if (last) note = last.slice(0, 400);
      }
    } catch {
      // yorum alınamazsa existing note/null ile devam
    }
    return {
      ok: true,
      status: issue.status ?? "bilinmiyor",
      note,
    };
  } catch (err) {
    return {
      ok: false,
      reason: `CEO servisine ulaşılamadı (${CEO_API_BASE_URL}): ${(err as Error).message}`,
    };
  }
}

// ---------------------------------------------------------------------------
// 173 — Aday düzeltme isteğinin MEVCUT CEO kartı üzerinden yönlendirilmesi.
//
// Sözleşme: asla yeni ANA görev açılmaz; istek kartın ALTINA çocuk görev
// olur (kart kimliği korunur). Kart engelliyse veya görevli ajan çağrılamı-
// yorsa yönlendirme DENENMEZ — istek panelde "recorded" olarak kalır ve
// son doğrulanan adım gerekçesiyle gösterilir (istek kaybolmaz).
// ---------------------------------------------------------------------------

export type CeoRoutingReadiness = {
  ready: boolean;
  cardStatus: string | null;
  agentStatus: string | null;
  reason: string | null;
};

const BLOCKED_CARD_STATUSES = new Set(["blocked", "done", "canceled", "cancelled"]);
const INVOKABLE_AGENT_STATES = new Set(["ready", "working", "idle"]);

/** Kart + atanan ajan canlı durumu: yönlendirme güvenli mi? */
export async function checkCeoCardRoutingReadiness(
  cardTaskId: string,
): Promise<CeoRoutingReadiness> {
  try {
    const res = await ceoFetch(`/api/issues/${cardTaskId}`);
    if (!res.ok) {
      return {
        ready: false,
        cardStatus: null,
        agentStatus: null,
        reason: `CEO kartı okunamadı (HTTP ${res.status}).`,
      };
    }
    const issue = (await res.json()) as {
      status?: string;
      assigneeAgentId?: string | null;
    };
    const cardStatus = issue.status ?? null;
    if (cardStatus && BLOCKED_CARD_STATUSES.has(cardStatus)) {
      return {
        ready: false,
        cardStatus,
        agentStatus: null,
        reason: `CEO kartı durumu: ${cardStatus}`,
      };
    }
    let agentStatus: string | null = null;
    if (issue.assigneeAgentId) {
      const ares = await ceoFetch(`/api/agents/${issue.assigneeAgentId}`);
      if (ares.ok) {
        const agent = (await ares.json()) as {
          status?: string;
          lifecycleState?: string;
        };
        agentStatus = agent.lifecycleState ?? agent.status ?? null;
        if (agentStatus && !INVOKABLE_AGENT_STATES.has(agentStatus)) {
          return {
            ready: false,
            cardStatus,
            agentStatus,
            reason: `Görevli ajan çağrılamıyor (durum: ${agentStatus}).`,
          };
        }
      }
    }
    return { ready: true, cardStatus, agentStatus, reason: null };
  } catch (err) {
    return {
      ready: false,
      cardStatus: null,
      agentStatus: null,
      reason: `CEO servisine ulaşılamadı (${CEO_API_BASE_URL}): ${(err as Error).message}`,
    };
  }
}

/**
 * Düzeltme görevini mevcut kartın ÇOCUĞU olarak açar; gerçek görev
 * kimliğini döner. Yalnız readiness kontrolü geçtikten sonra çağrılır.
 */
export async function dispatchCorrectionViaCeoCard(
  cardTaskId: string,
  payload: { title: string; description: string },
  idempotencyKey: string,
): Promise<CeoTaskResult> {
  try {
    const res = await ceoFetch(`/api/issues/${cardTaskId}/children`, {
      method: "POST",
      body: JSON.stringify({
        title: payload.title,
        description: payload.description,
        parentId: cardTaskId,
        status: "todo",
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return {
        ok: false,
        reason: `CEO kartı altına düzeltme görevi açılamadı (HTTP ${res.status}): ${body.slice(0, 200)}`,
      };
    }
    const issue = (await res.json()) as { id?: string; key?: string; identifier?: string };
    if (!issue.id) {
      return { ok: false, reason: "CEO API çocuk görev kimliği döndürmedi." };
    }
    // Uyandırma denemesi: hata gönderimi geçersiz kılmaz (170 kalıbı).
    await ceoFetch(`/api/agents/${CEO_AGENT_ID}/wakeup`, {
      method: "POST",
      body: JSON.stringify({
        idempotencyKey,
        reason: "Panel 173: aday düzeltme isteği öğretmene yönlendirildi.",
        // API enum'u timer|assignment|on_demand|automation — "panel" 400 dönüyordu.
        source: "on_demand",
      }),
    }).catch(() => undefined);

    return { ok: true, taskId: issue.id, taskKey: issue.key ?? issue.identifier ?? null };
  } catch (err) {
    return {
      ok: false,
      reason: `CEO servisine ulaşılamadı (${CEO_API_BASE_URL}): ${(err as Error).message}`,
    };
  }
}
