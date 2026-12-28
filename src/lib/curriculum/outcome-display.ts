/**
 * TDE kimliklendirme — S3 gösterim yardımcısı (2026-10-28).
 *
 * Resmî çatı kodu (`TDE1.1`) DB'de BİREBİR saklanır; hiçbir tabloya
 * türetilmiş kod yazılmaz. Ancak aynı çatı kod birden fazla temada
 * tekrar ettiği için düz listelerde/tablolarda/excel çıktılarında
 * nitelikli etiket GEREKLİDİR. Bu etiket anlık türetilir:
 *
 *   TDE1.1 + 9. sınıf + 3. tema → "TDE1.1@9-T3"
 *
 * Kurallar:
 *   - Yalnız çatı deseni (`^[A-Z]{2,4}\d+\.\d+$`) nitelenir.
 *   - Üç basamaklı 5 ders kodu (MAT.9.1.1) ve eski sayısal kodlar
 *     DEĞİŞMEZ; nitelik eklenmez (geriye dönük uyum).
 *   - Sınıf veya tema sırası bilinmiyorsa ham kod döner; uydurma
 *     nitelik üretilmez.
 *   - Bu fonksiyonun çıktısı ASLA `outcome_code` olarak kalıcı
 *     yazılmaz; yalnız gösterim/rapor içindir.
 */

/** TDE çatı kodu deseni: 2-4 büyük harf + sayı + nokta + sayı.
 *  TEK KAYNAK: TS katmanında desen burada yaşar; DB ikizi
 *  148_tde_kimlik_sozlesmesi.sql içindeki '^[A-Z]{2,4}[0-9]+\.[0-9]+$'
 *  regex'idir (SQL/TS paritesi qa_tde_kimlik_sozlesmesi.sql P1–P4 ile
 *  sabitlenir). Anahtar örnekler: TDE1.1 ✓, MAT.9.1.1 ✗ (üç basamaklı),
 *  12.1.1.1 ✗ (legacy sayısal), tde1.1 ✗ (büyük harf şartı). */
const CATI_KOD_DESENI = /^[A-Z]{2,4}\d+\.\d+$/

function tamSayiMi(deger: unknown): deger is number {
  return typeof deger === "number" && Number.isInteger(deger)
}

/** Kod resmî çatı (tema-bağımsız) deseninde mi? */
export function catiKoduMu(code: string): boolean {
  return CATI_KOD_DESENI.test(code.trim())
}

export interface NitelikBaglami {
  gradeLevel?: number | null
  topicSortOrder?: number | null
  /** Tema sırası yoksa okunabilir tema adı (yalnız gösterim). */
  topicName?: string | null
}

/**
 * Düz gösterim etiketi. Çatı kodu değilse ham kod aynen döner.
 * Bağlam eksikse ham kod döner (uydurma yok).
 */
export function nitelikliKazanimKodu(
  code: string,
  baglam: NitelikBaglami = {}
): string {
  const trimmed = code.trim()
  if (!catiKoduMu(trimmed)) return trimmed

  const grade = baglam.gradeLevel
  const sort = baglam.topicSortOrder

  if (tamSayiMi(grade) && tamSayiMi(sort)) {
    return `${trimmed}@${grade}-T${sort}`
  }
  if (tamSayiMi(grade) && baglam.topicName != null && baglam.topicName.trim() !== "") {
    return `${trimmed}@${grade}-${baglam.topicName.trim()}`
  }
  return trimmed
}

/**
 * Etiketten resmî kodu geri çözer (`TDE1.1@9-T3` → `TDE1.1`).
 * Bu bir KİMLİK çözümlemesi değildir; yalnız gösterim etiketini
 * temizler. Kimlik her zaman `outcome_id` ile taşınır.
 */
export function etikettenKazanimKodu(etiket: string): string {
  const trimmed = etiket.trim()
  const at = trimmed.indexOf("@")
  if (at < 0) return trimmed
  const code = trimmed.slice(0, at)
  return catiKoduMu(code) ? code : trimmed
}
