// @vitest-environment node
/**
 * AK-12 P10 — Operasyon sağlığı mapper/eşik testleri (203 RPC'si).
 *
 * Allowlist: RPC jsonb'sından beklenmeyen alan DTO'ya giremez; çarpık
 * sayısal/negatif değerler 0/null'a düşer. sureMetni sınırları sabittir.
 */

import { describe, expect, it } from "vitest"

import { mapOperasyonSagligi, sureMetni } from "./operasyon"

const RAW = {
  uretilme_at: "2026-12-28T20:00:00+00:00",
  kuyruklar: [
    { kuyruk: "gercek", durum: "calisiyor", gerekce: null, guncellendi_at: "x", gizli: "s" },
    { durum: "duraklatildi" }, // kuyruk yok → düşer
  ],
  aktif_isler: [
    {
      id: "j-1",
      tur: "denetim",
      grup: "waiting",
      kuyruk: "gercek",
      durum: "calisiyor",
      toplam: 300,
      islenen: 120,
      atlanan: 5,
      hata: 2,
      kota_mesaji: null,
      created_at: "2026-12-28T19:00:00Z",
    },
  ],
  kuyruklarin_geninligi_yok: true,
  kuyruk_geninligi: {
    ai_jobs: { queued: 12, pending: -3 },
    gate_gorevleri: { pending: 7 },
    gate_koslari_acik: 1,
    denetim_kalemleri: { bekliyor: 250 },
    recalc_bekleyen: 0,
    dagitim_aktif: "2",
  },
  en_eski_bekleyen_sn: { ai_job: 7200, gate_gorev: null, denetim_kalem: "x" },
  hatalar_24s: {
    ai_job_hata: 4,
    gate_gorev_hata: 0,
    denetim_kalem_hata: 9,
    dagitim_hata: 0,
    gate_gorev_ornekleri: [
      { gate_key: "answer", error_message: "timeout", created_at: "c", gizli: 1 },
    ],
    denetim_kalem_ornekleri: [],
  },
  calisanlar: [
    {
      worker_id: "w-1",
      tur: "is-motoru",
      kuyruk: "gercek",
      model: "evren/qwen3.8-flash-next",
      durum: "calisiyor",
      islenen: 55,
      son_mesaj: null,
      guncellendi_at: "2026-12-28T20:00:00Z",
      canli: true,
    },
  ],
}

describe("mapOperasyonSagligi", () => {
  it("geçerli ham payload tam DTO'ya eşlenir", () => {
    const dto = mapOperasyonSagligi(RAW)
    expect(dto).not.toBeNull()
    expect(dto?.kuyruklar).toHaveLength(1)
    expect(dto?.kuyruklar[0]?.kuyruk).toBe("gercek")
    expect(dto?.aktif_isler[0]?.islenen).toBe(120)
    expect(dto?.calisanlar[0]?.canli).toBe(true)
  })

  it("negatif/çarpık sayılar elenir; eksik alanlar varsayılana düşer", () => {
    const dto = mapOperasyonSagligi(RAW)
    expect(dto?.geninlik.ai_jobs).toEqual({ queued: 12 })
    expect(dto?.geninlik.dagitim_aktif).toBe(0) // "2" string → 0
    expect(dto?.yas.gate_gorev).toBeNull()
    expect(dto?.yas.denetim_kalem).toBeNull()
    expect(dto?.hatalar.gate_gorev_ornekleri[0]).not.toHaveProperty("gizli")
  })

  it("garbage girdiler null döner", () => {
    expect(mapOperasyonSagligi(null)).toBeNull()
    expect(mapOperasyonSagligi([])).toBeNull()
    expect(mapOperasyonSagligi("x")).toBeNull()
  })

  it("dizi olmayan listeler boş kalır", () => {
    const dto = mapOperasyonSagligi({ uretilme_at: null })
    expect(dto?.kuyruklar).toEqual([])
    expect(dto?.aktif_isler).toEqual([])
    expect(dto?.calisanlar).toEqual([])
  })
})

describe("sureMetni", () => {
  it("eşikler", () => {
    expect(sureMetni(null)).toBe("—")
    expect(sureMetni(45)).toBe("45sn")
    expect(sureMetni(12 * 60)).toBe("12dk")
    expect(sureMetni(2 * 3600 + 30 * 60)).toBe("2s 30dk")
    expect(sureMetni(3 * 86400 + 4 * 3600)).toBe("3g 4s")
  })
})
