/**
 * AK-12 P10 — Operasyon Sağlığı veri kenarı (migration 203).
 *
 * Salt-okunur pano: admin_operasyon_sagligi() tek çekim JSON döner;
 * bu modül allowlist mapper'larla güvenli DTO'ya çevirir. Hiçbir yazma
 * yolu yoktur (duraklat/devam 186'nın kendi RPC'lerindedir ve bu
 * panelin kapsamı dışındadır).
 */

import { createClient } from "@/lib/supabase/server"

type HasPermissionRpc = (
  functionName: "teacher_review_admin_has_permission",
  args: { p_permission_code: string },
) => Promise<{ data: boolean | null; error: { message: string } | null }>

type SaglikRpc = (
  functionName: "admin_operasyon_sagligi",
) => Promise<{ data: unknown; error: { message: string } | null }>

export const OPERASYON_MESSAGES = {
  title: "Operasyon Sağlığı",
  subtitle:
    "Kuyruk durumları, açık işler, kuyruk birikimi, son 24 saat hataları ve worker kalp atışları (salt okunur).",
  backToAdmin: "Panele dön",
  loadError:
    "Operasyon verisi şu anda okunamadı. Lütfen tekrar deneyin.",
  noPermission: "Bu sayfayı görüntülemek için yetkiniz yok.",
  kuyruklarTitle: "Denetim Kuyrukları",
  aktifIslerTitle: "Açık İşler (Motor)",
  geninlikTitle: "Kuyruk Genişliği",
  yasTitle: "En Eski Bekleyen İş",
  hatalarTitle: "Son 24 Saat Hatalar",
  calisanlarTitle: "Çalışanlar (Worker Kalp Atışı)",
  empty: "Kayıt yok",
  kuyrukLabel: "Kuyruk",
  durumLabel: "Durum",
  gerekceLabel: "Gerekçe",
  turLabel: "Tür",
  grupLabel: "Grup",
  toplamLabel: "Toplam",
  islenenLabel: "İşlenen",
  atlananLabel: "Atlanan",
  hataLabel: "Hata",
  workerLabel: "Worker",
  modelLabel: "Model",
  canliLabel: "Canlı",
  oluLabel: "Bayat",
  sonMesajLabel: "Son mesaj",
  guncellendiLabel: "Son kalp atışı",
  aiJobsLabel: "AI işleri",
  gateGorevLabel: "Gate görevleri",
  gateKosLabel: "Açık gate koşusu",
  denetimKalemLabel: "Denetim kalemleri",
  recalcLabel: "Yeniden hesaplama kuyruğu",
  dagitimLabel: "Aktif dağıtım",
  aiJobHataLabel: "AI işi hatası",
  gateGorevHataLabel: "Gate görevi hatası",
  denetimKalemHataLabel: "Denetim kalemi hatası",
  dagitimHataLabel: "Dağıtım hatası",
  orneklerTitle: "Hata örnekleri",
  uretilmeLabel: "Pano üretim zamanı",
} as const

// ------------------------------------------------------------
// DTO'lar
// ------------------------------------------------------------

export type KuyrukDurumu = {
  kuyruk: string
  durum: string
  gerekce: string | null
  guncellendi_at: string | null
}

export type AktifIs = {
  id: string
  tur: string
  grup: string
  kuyruk: string
  durum: string
  toplam: number
  islenen: number
  atlanan: number
  hata: number
  kota_mesaji: string | null
  created_at: string | null
}

export type Calisan = {
  worker_id: string
  tur: string
  kuyruk: string | null
  model: string | null
  durum: string
  islenen: number
  son_mesaj: string | null
  guncellendi_at: string | null
  canli: boolean
}

export type OperasyonSagligi = {
  uretilme_at: string | null
  kuyruklar: KuyrukDurumu[]
  aktif_isler: AktifIs[]
  geninlik: {
    ai_jobs: Record<string, number>
    gate_gorevleri: Record<string, number>
    gate_koslari_acik: number
    denetim_kalemleri: Record<string, number>
    recalc_bekleyen: number
    dagitim_aktif: number
  }
  yas: { ai_job: number | null; gate_gorev: number | null; denetim_kalem: number | null }
  hatalar: {
    ai_job_hata: number
    gate_gorev_hata: number
    denetim_kalem_hata: number
    dagitim_hata: number
    gate_gorev_ornekleri: Array<Record<string, string | null>>
    denetim_kalem_ornekleri: Array<Record<string, string | null>>
  }
  calisanlar: Calisan[]
}

// ------------------------------------------------------------
// Allowlist mapper'lar
// ------------------------------------------------------------

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null
}

function asRequiredString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : 0
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function asSayilar(value: unknown): Record<string, number> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {}
  const out: Record<string, number> = {}
  for (const [key, raw] of Object.entries(value)) {
    if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) out[key] = raw
  }
  return out
}

function asOrnekler(value: unknown): Array<Record<string, string | null>> {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
    .map((item) => {
      const out: Record<string, string | null> = {}
      for (const key of [
        "tur",
        "gate_key",
        "error_code",
        "error_message",
        "aday_kodu",
        "detay",
        "created_at",
        "islendigi_at",
      ]) {
        const raw = item[key]
        if (typeof raw === "string" || raw === null) out[key] = raw
      }
      return out
    })
}

export function mapOperasyonSagligi(raw: unknown): OperasyonSagligi | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>

  const gen = (r.kuyruk_geninligi ?? {}) as Record<string, unknown>
  const yas = (r.en_eski_bekleyen_sn ?? {}) as Record<string, unknown>
  const hat = (r.hatalar_24s ?? {}) as Record<string, unknown>

  const kuyruklar = Array.isArray(r.kuyruklar)
    ? r.kuyruklar
        .map((row) => {
          if (typeof row !== "object" || row === null) return null
          const q = row as Record<string, unknown>
          const kuyruk = asRequiredString(q.kuyruk)
          if (!kuyruk) return null
          return {
            kuyruk,
            durum: asString(q.durum) ?? "",
            gerekce: asString(q.gerekce),
            guncellendi_at: asString(q.guncellendi_at),
          }
        })
        .filter((row): row is KuyrukDurumu => row !== null)
    : []

  const aktifIsler = Array.isArray(r.aktif_isler)
    ? r.aktif_isler
        .map((row) => {
          if (typeof row !== "object" || row === null) return null
          const j = row as Record<string, unknown>
          const id = asRequiredString(j.id)
          if (!id) return null
          return {
            id,
            tur: asString(j.tur) ?? "",
            grup: asString(j.grup) ?? "",
            kuyruk: asString(j.kuyruk) ?? "",
            durum: asString(j.durum) ?? "",
            toplam: asNumber(j.toplam),
            islenen: asNumber(j.islenen),
            atlanan: asNumber(j.atlanan),
            hata: asNumber(j.hata),
            kota_mesaji: asString(j.kota_mesaji),
            created_at: asString(j.created_at),
          }
        })
        .filter((row): row is AktifIs => row !== null)
    : []

  const calisanlar = Array.isArray(r.calisanlar)
    ? r.calisanlar
        .map((row) => {
          if (typeof row !== "object" || row === null) return null
          const w = row as Record<string, unknown>
          const workerId = asRequiredString(w.worker_id)
          if (!workerId) return null
          return {
            worker_id: workerId,
            tur: asString(w.tur) ?? "",
            kuyruk: asString(w.kuyruk),
            model: asString(w.model),
            durum: asString(w.durum) ?? "",
            islenen: asNumber(w.islenen),
            son_mesaj: asString(w.son_mesaj),
            guncellendi_at: asString(w.guncellendi_at),
            canli: w.canli === true,
          }
        })
        .filter((row): row is Calisan => row !== null)
    : []

  return {
    uretilme_at: asString(r.uretilme_at),
    kuyruklar,
    aktif_isler: aktifIsler,
    geninlik: {
      ai_jobs: asSayilar(gen.ai_jobs),
      gate_gorevleri: asSayilar(gen.gate_gorevleri),
      gate_koslari_acik: asNumber(gen.gate_koslari_acik),
      denetim_kalemleri: asSayilar(gen.denetim_kalemleri),
      recalc_bekleyen: asNumber(gen.recalc_bekleyen),
      dagitim_aktif: asNumber(gen.dagitim_aktif),
    },
    yas: {
      ai_job: asNullableNumber(yas.ai_job),
      gate_gorev: asNullableNumber(yas.gate_gorev),
      denetim_kalem: asNullableNumber(yas.denetim_kalem),
    },
    hatalar: {
      ai_job_hata: asNumber(hat.ai_job_hata),
      gate_gorev_hata: asNumber(hat.gate_gorev_hata),
      denetim_kalem_hata: asNumber(hat.denetim_kalem_hata),
      dagitim_hata: asNumber(hat.dagitim_hata),
      gate_gorev_ornekleri: asOrnekler(hat.gate_gorev_ornekleri),
      denetim_kalem_ornekleri: asOrnekler(hat.denetim_kalem_ornekleri),
    },
    calisanlar,
  }
}

// ------------------------------------------------------------
// İzin + veri
// ------------------------------------------------------------

async function hasPermission(code: string): Promise<boolean> {
  const supabase = await createClient()
  const { data, error } = await (
    supabase.rpc.bind(supabase) as unknown as HasPermissionRpc
  )("teacher_review_admin_has_permission", { p_permission_code: code })
  return !error && data === true
}

/** P10 kapısı: ai.manage ∨ questions.approve ∨ audit.view (fail-closed). */
export async function hasOperasyonPermission(): Promise<boolean> {
  const codes = ["ai.manage", "questions.approve", "audit.view"] as const
  const checks = await Promise.all(codes.map((code) => hasPermission(code)))
  return checks.some((allowed) => allowed)
}

export async function getOperasyonSagligi(): Promise<OperasyonSagligi | null> {
  const supabase = await createClient()
  const rpc = supabase.rpc.bind(supabase) as unknown as SaglikRpc
  const { data, error } = await rpc("admin_operasyon_sagligi")
  if (error) return null
  return mapOperasyonSagligi(data)
}

/** Saniyeyi "3g 4s" / "12dk" / "45sn" biçimine çevirir (görüntüm yardımcısı). */
export function sureMetni(sn: number | null): string {
  if (sn === null || sn < 0) return "—"
  if (sn < 60) return `${Math.round(sn)}sn`
  if (sn < 3600) return `${Math.floor(sn / 60)}dk`
  if (sn < 86400) return `${Math.floor(sn / 3600)}s ${Math.floor((sn % 3600) / 60)}dk`
  return `${Math.floor(sn / 86400)}g ${Math.floor((sn % 86400) / 3600)}s`
}
