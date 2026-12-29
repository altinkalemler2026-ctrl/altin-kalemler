"use server"

/**
 * AK-BULK-KASA-01 — Seçili adayları hedef haftalık kasalarına toplu aktarma
 * sunucu aksiyonları (önizleme + tek yazma).
 *
 * TASARIM SÖZLEŞMESİ (aday detayındaki 178 akışının toplu bağlantısıdır):
 *  1. TEK KANONİK HEDEF ÇÖZÜCÜ: Kasa asla formdan gelmez; her aday için
 *     `admin_candidate_vault_hedefi` (178, salt okunur) `resolveCandidateVaultPlacement`
 *     ile yeniden çözülür. Bu modül hiçbir kasa/alt konu kararı TAŞIMAZ.
 *  2. KAPILAR BAYPAS EDİLMEZ: Yazıcı adımlar aday detayındaki
 *     `haftalikKasayaAktarAction` ile birebir aynı RPC zinciridir —
 *     gerekirse 040 yayın hazırlığı + `activate_question_for_students`,
 *     ardından `place_question_in_weekly_vault` (171; kapıyı kilit altında
 *     YENİDEN koşar, mükerrer yerleşimde 'already' → artış 0).
 *  3. BELİRSİZ ADAY BEKLER: Nihai onayı olmayan, hedefi çözülemeyen veya
 *     alt konusu belirsiz aday HİÇBİR yazıcı RPC'ye gitmez; gerekçesiyle
 *     "seçim bekliyor" olarak raporlanır (operatör aday detayından seçer).
 *  4. KAPSAM SUNUCUDA YENİDEN TÜRETİLİR: İstemci listesi güvenilmez;
 *     `get_bulk_gate_control_status` anlık görüntüsünde olmayan UUID reddedilir.
 *  5. İDEMPOTANS: Aynı seçim ikinci kez çalıştırıldığında yerleşik adaylar
 *     'already' ile sıfır artış döner; sayılar sabit kalır.
 *  6. HATALAR: Ham DB mesajı kullanıcıya taşınmaz.
 *  7. NEXT 16 KISITI: "use server" modülünde dışa yalnız async fonksiyon
 *     açılır (tip dışa aktarımı derleme-sonrası silinir).
 */

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { hasCandidateBatchReadPermission } from "@/lib/admin/candidate-batches"
import {
  mapBulkStatusSnapshot,
  parseBulkCandidateIds,
} from "@/lib/admin/bulk-gate-control"
import {
  resolveCandidateVaultPlacement,
  type KasaYerlesimHedefi,
} from "@/lib/admin/candidate-vault-placement"
import { mapGateRpcError } from "@/lib/admin/gate-verification-errors"
import { parseBatchUuid } from "@/lib/admin/candidate-batches-errors"

/** Tek koşuda aktarılabilecek azami aday sayısı (yerleşim RPC kalıbıyla uyumlu). */
const MAX_BULK_KASA_AKTARIM_CANDIDATES = 100

/**
 * Yetki kümesi — 178∩171 KESİŞİMİ (AK-12 düzeltmesi):
 *   171 yazıcı: ai.manage ∨ questions.approve ∨ questions.edit;
 *   178 çözümleyici: ai.manage ∨ questions.approve.
 * Akış önce 178'i çağırdığı için soru-düzenleme-only operatör TS kapısını
 * geçip her satırda 42501 alıyordu; TS kapısı DB'nin gerçekten kabul
 * ettiği kümeye daraltıldı (fail-closed eşitlik). Asıl kapı yine RPC'lerdir.
 */
const KASA_TRANSFER_PERMISSIONS = [
  "ai.manage",
  "questions.approve",
] as const

type GenericRpc = (
  functionName: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message: string } | null }>

export type BulkKasaSatirDurumu =
  | "aktarilabilir"
  | "onay_bekliyor"
  | "secur_bekliyor"
  | "engelli"
  | "zaten_yerlesik"
  | "yerlesti"
  | "basarisiz"
  | "kapsam_disi"

export interface BulkKasaSatir {
  stagingQuestionId: string
  candidatePosition: number | null
  adayKodu: string | null
  durum: BulkKasaSatirDurumu
  kasaKodu: string | null
  soruKodu: string | null
  /** Türkçe gerekçe (bekleyen/başarısız satırlarda zorunlu). */
  gerekce: string | null
}

export interface BulkKasaAktarimSonucu {
  ok: boolean
  ozet: {
    toplam: number
    aktarilabilir: number
    yerlesen: number
    zaten: number
    bekleyen: number
    basarisiz: number
  }
  satirlar: BulkKasaSatir[]
  message: string
}

const KASA_AKTARIM_MESSAGES = {
  authRequired: "Bu işlemi yapmak için giriş yapmalısınız.",
  forbidden:
    "Kasa aktarımı için yetkiniz yok. Bu işlem yalnız 'ai.manage', 'questions.approve' veya 'questions.edit' izinli hesapla yapılabilir.",
  readForbidden: "Bu panel için gerekli yetkiniz yok.",
  noSelection: "Hiçbir aday seçilmedi.",
  tooMany: `Tek seferde en fazla ${MAX_BULK_KASA_AKTARIM_CANDIDATES} aday aktarılabilir. Lütfen seçimi daraltın.`,
  generic: "İşlem şu anda tamamlanamadı. Lütfen tekrar deneyin.",
  batchMismatch: "Aday bu pakette (görünür kapsamda) bulunamadı.",
  hedefCozulemedi: "Hedef kasa çözümlenemedi (178 hedef RPC'si yanıt vermedi).",
  onayBekliyor: "Nihai onay yapılmadan kasaya aktarılamaz; önce aday kararı onaylayın.",
  altKonuBelirsiz:
    "Alt konu çözülemedi; aday detayındaki alt konu listesinden seçim yapıp yeniden deneyin.",
  engelli: "Aktarım engelli: ",
  yerlesti: (soruKodu: string, kasaKodu: string) =>
    `Aktarım tamam: soru ${soruKodu} → ${kasaKodu}.`,
  zaten: (soruKodu: string, kasaKodu: string) =>
    `Zaten yerleşik — artış yok: soru ${soruKodu} → ${kasaKodu}.`,
  previewDone: (uygun: number, bekleyen: number, zaten: number) =>
    `Önizleme tamamlandı: ${uygun} aday aktarılabilir, ${bekleyen} aday gerekçeli bekliyor, ${zaten} aday zaten yerleşik. Aktarma yalnız önizlemeden sonra, ayrı onayla yapılır.`,
  assignDone: (yerlesen: number, zaten: number, bekleyen: number) =>
    `Aktarma tamamlandı: ${yerlesen} aday yerleşti, ${zaten} aday zaten yerleşikti (artış yok), ${bekleyen} aday gerekçesiyle bekliyor.`,
} as const

function emptyResult(message: string): BulkKasaAktarimSonucu {
  return {
    ok: false,
    ozet: { toplam: 0, aktarilabilir: 0, yerlesen: 0, zaten: 0, bekleyen: 0, basarisiz: 0 },
    satirlar: [],
    message,
  }
}

function readField(formData: FormData, key: string): string {
  const value = formData.get(key)
  return typeof value === "string" ? value : ""
}

function readList(formData: FormData, key: string): string[] {
  const value = formData.getAll(key)
  return value.filter((entry): entry is string => typeof entry === "string")
}

/** Tekrarları sırayı koruyarak ayıklar (deterministik iş sırası). */
function dedupe(ids: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id)
      out.push(id)
    }
  }
  return out
}

async function hasPermission(code: string): Promise<boolean> {
  const supabase = await createClient()
  const rpc = supabase.rpc.bind(supabase) as unknown as GenericRpc
  const { data, error } = await rpc("teacher_review_admin_has_permission", {
    p_permission_code: code,
  })
  return !error && data === true
}

/** Ortak doğrulama + kapsam yeniden türetme; hata mesajı dönemezse aday sırasıyla döner. */
async function dogrulaVeKapsam(formData: FormData): Promise<
  | { hata: string }
  | { hata: null; rpc: GenericRpc; satirBilgi: Map<string, { position: number; adayKodu: string | null }> }
> {
  const batchId = parseBatchUuid(readField(formData, "batchId").trim())
  if (!batchId) return { hata: KASA_AKTARIM_MESSAGES.generic }

  const rawIds = parseBulkCandidateIds(readList(formData, "candidateIds"))
  if (rawIds.length === 0) return { hata: KASA_AKTARIM_MESSAGES.noSelection }
  const candidateIds = dedupe(rawIds)
  if (candidateIds.length > MAX_BULK_KASA_AKTARIM_CANDIDATES) {
    return { hata: KASA_AKTARIM_MESSAGES.tooMany }
  }

  const supabase = await createClient()
  const { data: userData } = await supabase.auth.getUser()
  if (!userData.user) return { hata: KASA_AKTARIM_MESSAGES.authRequired }
  if (!(await hasCandidateBatchReadPermission())) {
    return { hata: KASA_AKTARIM_MESSAGES.readForbidden }
  }
  let permissionOk = false
  for (const code of KASA_TRANSFER_PERMISSIONS) {
    if (await hasPermission(code)) {
      permissionOk = true
      break
    }
  }
  if (!permissionOk) return { hata: KASA_AKTARIM_MESSAGES.forbidden }

  const rpc = supabase.rpc.bind(supabase) as unknown as GenericRpc
  const { data: statusData, error: statusError } = await rpc(
    "get_bulk_gate_control_status",
    { p_batch_id: batchId }
  )
  if (statusError) return { hata: KASA_AKTARIM_MESSAGES.generic }

  const snapshot = mapBulkStatusSnapshot(statusData)
  const satirBilgi = new Map<string, { position: number; adayKodu: string | null }>()
  for (const row of snapshot.candidates) {
    satirBilgi.set(row.stagingQuestionId, {
      position: row.candidatePosition,
      adayKodu: row.clientQuestionId,
    })
  }

  // Deterministik sıra çağıranda kurulur; burada yalnız kapsam bilgisi tutulur.
  // Kapsam dışı UUID'ler sessizce düşmez; çağıran, satirBilgi'de olmayan
  // kimliği satırda `kapsam_disi` olarak raporlar.
  return { hata: null, rpc, satirBilgi }
}

/** Deterministik sıra: paket içi aday konumuna göre. */
function adaySirasiyla(
  ids: string[],
  satirBilgi: Map<string, { position: number; adayKodu: string | null }>
): string[] {
  return [...ids].sort((a, b) => {
    const pa = satirBilgi.get(a)?.position ?? Number.MAX_SAFE_INTEGER
    const pb = satirBilgi.get(b)?.position ?? Number.MAX_SAFE_INTEGER
    if (pa !== pb) return pa - pb
    return a < b ? -1 : 1
  })
}

/** 178 hedefini panel satırına çevirir (yazmasız). */
function hedefiSiniflandir(hedef: KasaYerlesimHedefi | null): {
  durum: BulkKasaSatirDurumu
  gerekce: string | null
} {
  if (!hedef) {
    return { durum: "basarisiz", gerekce: KASA_AKTARIM_MESSAGES.hedefCozulemedi }
  }
  if (hedef.durum === "zaten_yerlesik") {
    return { durum: "zaten_yerlesik", gerekce: null }
  }
  if (hedef.durum === "onay_bekliyor") {
    return { durum: "onay_bekliyor", gerekce: KASA_AKTARIM_MESSAGES.onayBekliyor }
  }
  if (hedef.durum === "engelli") {
    return {
      durum: "engelli",
      gerekce: `${KASA_AKTARIM_MESSAGES.engelli}${hedef.sebepListesi.join(" ") || "Somut gerekçe RPC'den alınamadı."}`,
    }
  }
  // yerlesebilir | soru_pasif → alt konu çözümü zorunlu
  if (hedef.altKonuBelirsiz || !hedef.altKonuId) {
    return { durum: "secur_bekliyor", gerekce: KASA_AKTARIM_MESSAGES.altKonuBelirsiz }
  }
  if (!hedef.soruId || !hedef.kasaId) {
    return { durum: "basarisiz", gerekce: "Soru ya da hedef kasa kimliği çözülemedi." }
  }
  return { durum: "aktarilabilir", gerekce: null }
}

/**
 * ÖNİZLEME (salt okunur): seçili adayların hedef kasalarını 178 ile çözer;
 * hiçbir yazıcı RPC'ye gitmez.
 */
export async function previewBulkKasaTransferAction(
  formData: FormData
): Promise<BulkKasaAktarimSonucu> {
  const ctx = await dogrulaVeKapsam(formData)
  if (!("rpc" in ctx)) return emptyResult(ctx.hata)

  const rawIds = adaySirasiyla(
    dedupe(parseBulkCandidateIds(readList(formData, "candidateIds"))),
    ctx.satirBilgi
  )
  const satirlar: BulkKasaSatir[] = []
  let aktarilabilir = 0
  let zaten = 0
  let bekleyen = 0
  let basarisiz = 0

  for (const stagingQuestionId of rawIds) {
    const bilgi = ctx.satirBilgi.get(stagingQuestionId)
    if (!bilgi) {
      basarisiz += 1
      satirlar.push({
        stagingQuestionId,
        candidatePosition: null,
        adayKodu: null,
        durum: "kapsam_disi",
        kasaKodu: null,
        soruKodu: null,
        gerekce: KASA_AKTARIM_MESSAGES.batchMismatch,
      })
      continue
    }
    const hedef = await resolveCandidateVaultPlacement(stagingQuestionId)
    const sinif = hedefiSiniflandir(hedef)
    if (sinif.durum === "aktarilabilir") aktarilabilir += 1
    else if (sinif.durum === "zaten_yerlesik") zaten += 1
    else if (sinif.durum === "basarisiz" || sinif.durum === "kapsam_disi") basarisiz += 1
    else bekleyen += 1
    satirlar.push({
      stagingQuestionId,
      candidatePosition: bilgi.position,
      adayKodu: bilgi.adayKodu ?? hedef?.adayKodu ?? null,
      durum: sinif.durum,
      kasaKodu: hedef?.kasaKodu ?? null,
      soruKodu: hedef?.soruKodu ?? null,
      gerekce: sinif.gerekce,
    })
  }

  return {
    ok: basarisiz === 0,
    ozet: {
      toplam: rawIds.length,
      aktarilabilir,
      yerlesen: 0,
      zaten,
      bekleyen,
      basarisiz,
    },
    satirlar,
    message: KASA_AKTARIM_MESSAGES.previewDone(aktarilabilir, bekleyen, zaten),
  }
}

/** 040 yayın adımı (aday detayı akışıyla birebir; pasif soru için). */
async function yayinaHazirlaVeAktiflestir(
  rpc: GenericRpc,
  soruId: string
): Promise<{ ok: true } | { ok: false; sebep: string }> {
  const hazirlik = await rpc("check_question_activation_readiness", {
    p_question_id: soruId,
  })
  if (hazirlik.error) {
    return { ok: false, sebep: `Yayın hazırlığı okunamadı: ${mapGateRpcError(hazirlik.error.message)}` }
  }
  const r = (hazirlik.data ?? {}) as {
    can_activate?: boolean
    blocking_reasons?: Array<{ message?: string }>
  }
  if (r.can_activate !== true) {
    const sebepler = (r.blocking_reasons ?? [])
      .map((b) => b.message)
      .filter((m): m is string => typeof m === "string" && m.length > 0)
    return {
      ok: false,
      sebep: `Soru yayına hazır değil: ${sebepler.join(" ") || "040 hazırlık kapısı izin vermedi."}`,
    }
  }
  const activate = await rpc("activate_question_for_students", {
    p_question_id: soruId,
    p_reason: "Haftalık kasa aktarımı — aday havuzu toplu paneli",
  })
  if (activate.error) {
    return { ok: false, sebep: `Soru etkinleştirilemedi: ${mapGateRpcError(activate.error.message)}` }
  }
  const aStatus = (activate.data as { status?: string } | null)?.status
  if (aStatus === undefined || aStatus === "rejected") {
    return { ok: false, sebep: "Soru etkinleştirme sonucu doğrulanamadı; yerleşim yapılmadı." }
  }
  return { ok: true }
}

/**
 * YAZMA: seçili ve uygun adayları kendi hedef kasalarına yerleştirir.
 * Yerleşim RPC'si (171) mükerrer denemede 'already' döner → İKİNCİ TIKLAMA
 * SAYILARI DEĞİŞTİRMEZ. Belirsiz/onaysız/engelli aday yazıcıya gitmez.
 */
export async function executeBulkKasaTransferAction(
  formData: FormData
): Promise<BulkKasaAktarimSonucu> {
  const ctx = await dogrulaVeKapsam(formData)
  if (!("rpc" in ctx)) return emptyResult(ctx.hata)

  const rawIds = adaySirasiyla(
    dedupe(parseBulkCandidateIds(readList(formData, "candidateIds"))),
    ctx.satirBilgi
  )
  const satirlar: BulkKasaSatir[] = []
  let yerlesen = 0
  let zaten = 0
  let bekleyen = 0
  let basarisiz = 0
  let aktarilabilir = 0

  for (const stagingQuestionId of rawIds) {
    const bilgi = ctx.satirBilgi.get(stagingQuestionId)
    if (!bilgi) {
      basarisiz += 1
      satirlar.push({
        stagingQuestionId,
        candidatePosition: null,
        adayKodu: null,
        durum: "kapsam_disi",
        kasaKodu: null,
        soruKodu: null,
        gerekce: KASA_AKTARIM_MESSAGES.batchMismatch,
      })
      continue
    }
    const hedef = await resolveCandidateVaultPlacement(stagingQuestionId)
    const sinif = hedefiSiniflandir(hedef)
    if (sinif.durum !== "aktarilabilir" && sinif.durum !== "zaten_yerlesik") {
      if (sinif.durum === "basarisiz" || sinif.durum === "kapsam_disi") basarisiz += 1
      else bekleyen += 1
      satirlar.push({
        stagingQuestionId,
        candidatePosition: bilgi.position,
        adayKodu: bilgi.adayKodu ?? hedef?.adayKodu ?? null,
        durum: sinif.durum,
        kasaKodu: hedef?.kasaKodu ?? null,
        soruKodu: hedef?.soruKodu ?? null,
        gerekce: sinif.gerekce,
      })
      continue
    }
    if (sinif.durum === "zaten_yerlesik") {
      zaten += 1
      satirlar.push({
        stagingQuestionId,
        candidatePosition: bilgi.position,
        adayKodu: bilgi.adayKodu ?? hedef?.adayKodu ?? null,
        durum: "zaten_yerlesik",
        kasaKodu: hedef?.kasaKodu ?? null,
        soruKodu: hedef?.soruKodu ?? null,
        gerekce: KASA_AKTARIM_MESSAGES.zaten(
          hedef?.soruKodu ?? "?",
          hedef?.kasaKodu ?? "?"
        ),
      })
      continue
    }
    if (!hedef?.soruId || !hedef.kasaId || !hedef.altKonuId) {
      basarisiz += 1
      satirlar.push({
        stagingQuestionId,
        candidatePosition: bilgi.position,
        adayKodu: bilgi.adayKodu ?? hedef?.adayKodu ?? null,
        durum: "basarisiz",
        kasaKodu: hedef?.kasaKodu ?? null,
        soruKodu: hedef?.soruKodu ?? null,
        gerekce: "Soru ya da hedef kasa kimliği çözülemedi; aktarım yapılmadı.",
      })
      continue
    }
    aktarilabilir += 1

    // 1) Gerekirse 040 yayın adımı (idempotent: yalnız pasif soru için denenir).
    if (!hedef.soruAktif) {
      const aktif = await yayinaHazirlaVeAktiflestir(ctx.rpc, hedef.soruId)
      if (!aktif.ok) {
        basarisiz += 1
        satirlar.push({
          stagingQuestionId,
          candidatePosition: bilgi.position,
          adayKodu: bilgi.adayKodu ?? hedef.adayKodu,
          durum: "basarisiz",
          kasaKodu: hedef.kasaKodu,
          soruKodu: hedef.soruKodu,
          gerekce: aktif.sebep,
        })
        continue
      }
    }

    // 2) 171 yerleşim yazıcısı (kapı kilit altında yeniden koşar).
    const yerlesim = await ctx.rpc("place_question_in_weekly_vault", {
      p_vault_id: hedef.kasaId,
      p_question_id: hedef.soruId,
      p_subtopic_id: hedef.altKonuId,
      p_source: "manual",
    })
    if (yerlesim.error) {
      basarisiz += 1
      satirlar.push({
        stagingQuestionId,
        candidatePosition: bilgi.position,
        adayKodu: bilgi.adayKodu ?? hedef.adayKodu,
        durum: "basarisiz",
        kasaKodu: hedef.kasaKodu,
        soruKodu: hedef.soruKodu,
        gerekce: `Haftalık yerleşim reddedildi: ${mapGateRpcError(yerlesim.error.message)}`,
      })
      continue
    }
    const sonuc = (yerlesim.data ?? {}) as { status?: string }
    if (sonuc.status === "already") {
      zaten += 1
      satirlar.push({
        stagingQuestionId,
        candidatePosition: bilgi.position,
        adayKodu: bilgi.adayKodu ?? hedef.adayKodu,
        durum: "zaten_yerlesik",
        kasaKodu: hedef.kasaKodu,
        soruKodu: hedef.soruKodu,
        gerekce: KASA_AKTARIM_MESSAGES.zaten(hedef.soruKodu ?? "?", hedef.kasaKodu ?? "?"),
      })
      continue
    }
    if (sonuc.status !== "placed") {
      basarisiz += 1
      satirlar.push({
        stagingQuestionId,
        candidatePosition: bilgi.position,
        adayKodu: bilgi.adayKodu ?? hedef.adayKodu,
        durum: "basarisiz",
        kasaKodu: hedef.kasaKodu,
        soruKodu: hedef.soruKodu,
        gerekce: "Yerleşim sonucu beklenmedik; kasa içeriğini panelden doğrulayın.",
      })
      continue
    }
    yerlesen += 1
    satirlar.push({
      stagingQuestionId,
      candidatePosition: bilgi.position,
      adayKodu: bilgi.adayKodu ?? hedef.adayKodu,
      durum: "yerlesti",
      kasaKodu: hedef.kasaKodu,
      soruKodu: hedef.soruKodu,
      gerekce: KASA_AKTARIM_MESSAGES.yerlesti(hedef.soruKodu ?? "?", hedef.kasaKodu ?? "?"),
    })
  }

  revalidatePath(`/admin/candidate-batches/${readField(formData, "batchId")}/adaylar`)
  revalidatePath(`/admin/candidate-batches/${readField(formData, "batchId")}`)
  revalidatePath("/admin/questions")

  return {
    ok: basarisiz === 0,
    ozet: {
      toplam: rawIds.length,
      aktarilabilir,
      yerlesen,
      zaten,
      bekleyen,
      basarisiz,
    },
    satirlar,
    message: KASA_AKTARIM_MESSAGES.assignDone(yerlesen, zaten, bekleyen),
  }
}
