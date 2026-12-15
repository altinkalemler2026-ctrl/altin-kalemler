import { createClient } from "@/lib/supabase/server"

/**
 * 178 — Aday → haftalık kasa hedef çözümlemesi (yalnızca okuma).
 *
 * - Panel, onay ÖNCESİNDE operatöre aday künyesini + talep soy hattından
 *   çözülen HEDEF KASAYI birlikte gösterir; aktarım hedefi asla istemciden
 *   gelmez, sunucuda staging → request → vault zincirinden çözülür.
 * - Bu modül hiçbir eşik/kabul kararı TAŞIMAZ; durum makinesi 178'in
 *   (`admin_candidate_vault_hedefi`) çıktısının birebir çevirisidir.
 *   Nihai yerleşim kapısı yine 171 `weekly_placement_gate` +
 *   `place_question_in_weekly_vault` RPC'lerindedir.
 * - Ham RPC hatası dışarı sızmaz; fonksiyon tanımsızsa (PGRST202) null
 *   döner ve bölüm sessizce görünmez (170 kalıbı).
 */

export type KasaYerlesimDurumu =
  | "engelli"
  | "onay_bekliyor"
  | "soru_pasif"
  | "yerlesebilir"
  | "zaten_yerlesik"

export interface AltKonuSecenegi {
  id: string
  ad: string
  ilkHafta: number | null
}

export interface KasaYerlesimHedefi {
  durum: KasaYerlesimDurumu
  sebepKodu: string | null
  sebepListesi: string[]
  stagingId: string
  adayKodu: string | null
  talepId: string | null
  talepDurumu: string | null
  sinif: number | null
  ders: string | null
  kazanım: string | null
  zorluk: string | null
  kasaId: string | null
  kasaKodu: string | null
  kasaHafta: number | null
  altKonuId: string | null
  altKonuAdi: string | null
  altKonuBelirsiz: boolean
  altKonuSecenekleri: AltKonuSecenegi[]
  soruId: string | null
  soruKodu: string | null
  soruOnayli: boolean
  soruAktif: boolean
  umyelikId: string | null
  umyelikDurumu: string | null
  yerlesimId: string | null
  yerlesimDurumu: string | null
}

type GenericRpc = (
  functionName: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

function asBoolean(value: unknown): boolean {
  return value === true
}

const DURUMLAR: readonly KasaYerlesimDurumu[] = [
  "engelli",
  "onay_bekliyor",
  "soru_pasif",
  "yerlesebilir",
  "zaten_yerlesik",
]

/** 178 jsonb çıktısını DTO'ya çevirir; tanınmayan durum → null (fail-closed). */
export function parseKasaYerlesimHedefi(raw: unknown): KasaYerlesimHedefi | null {
  if (typeof raw !== "object" || raw === null) return null
  const o = raw as Record<string, unknown>
  const durum = asString(o.durum)
  if (!durum || !DURUMLAR.includes(durum as KasaYerlesimDurumu)) return null
  const stagingId = asString(o.staging_id)
  if (!stagingId || !UUID_PATTERN.test(stagingId)) return null

  const sebepler = Array.isArray(o.sebep_listesi)
    ? o.sebep_listesi.filter((s): s is string => typeof s === "string")
    : []
  const secenekler = Array.isArray(o.alt_konu_secenekleri)
    ? o.alt_konu_secenekleri
        .map((s): AltKonuSecenegi | null => {
          if (typeof s !== "object" || s === null) return null
          const row = s as Record<string, unknown>
          const id = asString(row.id)
          const ad = asString(row.ad)
          if (!id || !ad || !UUID_PATTERN.test(id)) return null
          return { id, ad, ilkHafta: asNumber(row.ilk_hafta) }
        })
        .filter((s): s is AltKonuSecenegi => s !== null)
    : []

  return {
    durum: durum as KasaYerlesimDurumu,
    sebepKodu: asString(o.sebep_kodu),
    sebepListesi: sebepler,
    stagingId,
    adayKodu: asString(o.aday_kodu),
    talepId: asString(o.talep_id),
    talepDurumu: asString(o.talep_durumu),
    sinif: asNumber(o.sinif),
    ders: asString(o.ders),
    kazanım: asString(o.kazanım),
    zorluk: asString(o.zorluk),
    kasaId: asString(o.kasa_id),
    kasaKodu: asString(o.kasa_kodu),
    kasaHafta: asNumber(o.kasa_hafta),
    altKonuId: asString(o.alt_konu_id),
    altKonuAdi: asString(o.alt_konu_adi),
    altKonuBelirsiz: asBoolean(o.alt_konu_belirsiz),
    altKonuSecenekleri: secenekler,
    soruId: asString(o.soru_id),
    soruKodu: asString(o.soru_kodu),
    soruOnayli: asBoolean(o.soru_onayli),
    soruAktif: asBoolean(o.soru_aktif),
    umyelikId: asString(o.umyelik_id),
    umyelikDurumu: asString(o.umyelik_durumu),
    yerlesimId: asString(o.yerlesim_id),
    yerlesimDurumu: asString(o.yerlesim_durumu),
  }
}

/**
 * Seçili adayın haftalık kasa hedefini çözer. Yetki RPC içinde
 * fail-closed denetlenir; bu sarmalayıcı yalnız okur ve çevirir.
 */
export async function resolveCandidateVaultPlacement(
  stagingQuestionId: string,
): Promise<KasaYerlesimHedefi | null> {
  if (!UUID_PATTERN.test(stagingQuestionId)) return null
  const supabase = await createClient()
  const rpc = supabase.rpc.bind(supabase) as unknown as GenericRpc
  const { data, error } = await rpc("admin_candidate_vault_hedefi", {
    p_staging_question_id: stagingQuestionId,
  })
  if (error) return null
  return parseKasaYerlesimHedefi(data)
}

/** Aktarım yüzeylerindeki kısa UUID gösterimi (log/taşıma kimliği değil, iz). */
export function kisaKimlik(id: string | null): string {
  if (!id) return "—"
  return `${id.slice(0, 8)}…${id.slice(-4)}`
}
