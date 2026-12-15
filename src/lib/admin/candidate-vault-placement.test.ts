import { describe, expect, it } from "vitest"
import {
  kisaKimlik,
  parseKasaYerlesimHedefi,
} from "./candidate-vault-placement"

/**
 * 178 DTO ayrıştırıcısının birim testleri. Amaç: RPC jsonb sözleşmesindeki
 * alanların DTO'ya fail-closed çevrilmesi — tanınmayan durum/bozuk kimlik
 * ASLA yerleşim yüzeyine taşınmaz.
 */

const TAM_HEDEF = {
  durum: "yerlesebilir",
  sebep_kodu: null,
  sebep_listesi: [],
  staging_id: "fa00000b-0000-4000-8000-00000000000b",
  aday_kodu: "QA-TASIM-B-001",
  talep_id: "fa000001-0000-4000-8000-000000000001",
  talep_durumu: "approved",
  sinif: 9,
  ders: "Matematik",
  kazanım: "MAT.9.1.1",
  zorluk: "easy",
  kasa_id: "9623ce79-8f1a-43da-8b98-1cf7da9a35f8",
  kasa_kodu: "9.Matematik.kolay.13",
  kasa_hafta: 13,
  alt_konu_id: "a6090000-0000-4000-8000-000000000001",
  alt_konu_adi: "Gerçek Sayıların Üslü ve Köklü Gösterimleri",
  alt_konu_belirsiz: false,
  alt_konu_secenekleri: [
    { id: "a6090000-0000-4000-8000-000000000001", ad: "Üslü/Köklü", ilk_hafta: 1 },
  ],
  soru_id: "11111111-1111-4111-8111-111111111111",
  soru_kodu: "QA-TASIM-B-001",
  soru_onayli: true,
  soru_aktif: true,
  umyelik_id: null,
  umyelik_durumu: null,
  yerlesim_id: null,
  yerlesim_durumu: null,
  staging_durumu: "approved",
}

describe("parseKasaYerlesimHedefi", () => {
  it("tam hedefi birebir DTO'ya çevirir", () => {
    const dto = parseKasaYerlesimHedefi(TAM_HEDEF)
    expect(dto).not.toBeNull()
    expect(dto?.durum).toBe("yerlesebilir")
    expect(dto?.kasaKodu).toBe("9.Matematik.kolay.13")
    expect(dto?.altKonuSecenekleri).toHaveLength(1)
    expect(dto?.altKonuSecenekleri[0]?.ilkHafta).toBe(1)
    expect(dto?.soruOnayli).toBe(true)
  })

  it("tanınmayan durumu reddeder (fail-closed)", () => {
    expect(
      parseKasaYerlesimHedefi({ ...TAM_HEDEF, durum: "koturum_gibiyse_yerlestir" }),
    ).toBeNull()
  })

  it("bozuk staging kimliğini reddeder", () => {
    expect(
      parseKasaYerlesimHedefi({ ...TAM_HEDEF, staging_id: "olmayan-kimlik" }),
    ).toBeNull()
  })

  it("geçersiz alt konu seçeneklerini elemekle yetinir, hedefi düşürmez", () => {
    const dto = parseKasaYerlesimHedefi({
      ...TAM_HEDEF,
      durum: "onay_bekliyor",
      alt_konu_secenekleri: [
        { id: "bozuk", ad: "X", ilk_hafta: null },
        { id: "a6090000-0000-4000-8000-000000000002", ad: "Geçerli", ilk_hafta: 3 },
      ],
    })
    expect(dto?.altKonuSecenekleri.map((s) => s.ad)).toEqual(["Geçerli"])
  })

  it("sebep listesinin dizi dışı elemanlarını atar", () => {
    const dto = parseKasaYerlesimHedefi({
      ...TAM_HEDEF,
      durum: "engelli",
      sebep_kodu: "talep_baglantisi_eksik",
      sebep_listesi: ["Somut gerekçe", 42, null],
    })
    expect(dto?.sebepListesi).toEqual(["Somut gerekçe"])
  })

  it("dizi/null girdilerde null döner", () => {
    expect(parseKasaYerlesimHedefi(null)).toBeNull()
    expect(parseKasaYerlesimHedefi("durum=yerlesebilir")).toBeNull()
    expect(parseKasaYerlesimHedefi([])).toBeNull()
  })
})

describe("kisaKimlik", () => {
  it("kısaltır ve boşu — basar", () => {
    expect(kisaKimlik("fa00000b-0000-4000-8000-00000000000b")).toBe(
      "fa00000b…000b",
    )
    expect(kisaKimlik(null)).toBe("—")
  })
})
