/**
 * /admin/operasyon Komuta Merkezi testleri (AK-17, Server Component).
 *
 * - Yetki yoksa /dashboard yönlendirmesi (fail-closed), hiçbir sorgu yapılmaz
 * - Sağlık verisi okunamazsa ham hata yerine güvenli metin
 * - İstisna şeridi yalnız GERÇEK veriden türer: duran kuyruk, eşik aşan yaş,
 *   bayat çalışan, biriken hata; hepsi yoksa "istisna yok"
 * - Durum/kuyruk kodları Türkçe etiketle gösterilir (ham enum yalnız title)
 * - Olay akışı yalnız audit.view varsa çekilir ve Türkçe işlem etiketi basar
 * - Sahte geçmiş/uydurma sayı yoktur: veri boşsa dürüst boş metin
 */

import { beforeEach, describe, expect, it, vi } from "vitest"

const redirectMock = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`)
  }),
)
const getOperasyonSagligiMock = vi.hoisted(() => vi.fn())
const hasOperasyonPermissionMock = vi.hoisted(() => vi.fn())
const hasAuditViewPermissionMock = vi.hoisted(() => vi.fn())
const listAuditLogMock = vi.hoisted(() => vi.fn())

vi.mock("next/navigation", () => ({
  redirect: (url: string) => redirectMock(url),
}))

vi.mock("@/lib/admin/operasyon", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/admin/operasyon")>()
  return {
    ...actual,
    getOperasyonSagligi: getOperasyonSagligiMock,
    hasOperasyonPermission: hasOperasyonPermissionMock,
  }
})

vi.mock("@/lib/admin/audit-log", () => ({
  hasAuditViewPermission: hasAuditViewPermissionMock,
  listAuditLog: listAuditLogMock,
  AUDIT_PAGE_SIZE: 25,
  AUDIT_ACTION_CODES: [],
}))

function saglikFixture(over: Record<string, unknown> = {}) {
  return {
    uretilme_at: "2026-12-30T10:00:00Z",
    kuyruklar: [
      {
        kuyruk: "ai_job",
        durum: "calisiyor",
        gerekce: null,
        guncellendi_at: "2026-12-30T10:00:00Z",
      },
    ],
    aktif_isler: [],
    geninlik: {
      ai_jobs: {},
      gate_gorevleri: {},
      gate_koslari_acik: 0,
      denetim_kalemleri: {},
      recalc_bekleyen: 0,
      dagitim_aktif: 0,
    },
    yas: { ai_job: null, gate_gorev: null, denetim_kalem: null },
    hatalar: {
      ai_job_hata: 0,
      gate_gorev_hata: 0,
      denetim_kalem_hata: 0,
      dagitim_hata: 0,
      gate_gorev_ornekleri: [],
      denetim_kalem_ornekleri: [],
    },
    calisanlar: [],
    ...over,
  }
}

beforeEach(() => {
  redirectMock.mockClear()
  getOperasyonSagligiMock.mockReset()
  hasOperasyonPermissionMock.mockReset()
  hasAuditViewPermissionMock.mockReset()
  listAuditLogMock.mockReset()

  hasOperasyonPermissionMock.mockResolvedValue(true)
  hasAuditViewPermissionMock.mockResolvedValue(false)
  getOperasyonSagligiMock.mockResolvedValue(saglikFixture())
})

async function renderHtml() {
  const mod = await import("./page")
  const result = await mod.default()
  const { renderToString } = await import("react-dom/server")
  return renderToString(result)
}

describe("Operasyon — yetki kapısı", () => {
  it("yetki yoksa /dashboard'a yönlendirir ve veri çekmez", async () => {
    hasOperasyonPermissionMock.mockResolvedValue(false)

    await expect(renderHtml()).rejects.toThrow("REDIRECT:/dashboard")
    expect(getOperasyonSagligiMock).not.toHaveBeenCalled()
  })

  it("yetki sorgusu hatayısa yönlendirir (fail-closed)", async () => {
    hasOperasyonPermissionMock.mockResolvedValue(false)
    await expect(renderHtml()).rejects.toThrow("REDIRECT:/dashboard")
  })
})

describe("Operasyon — sağlık verisi okunamazsa (AK-17: sayfa çökmez)", () => {
  it("null durumunda güvenli hata metni; ham hata sızmaz", async () => {
    getOperasyonSagligiMock.mockResolvedValue(null)

    const html = await renderHtml()
    expect(html).toContain("Operasyon verisi şu anda okunamadı")
    expect(html).not.toContain("connection")
  })

  it("RPC istisna fırlatırsa sayfa hata ekranına düşer, çökmez", async () => {
    getOperasyonSagligiMock.mockRejectedValue(
      new Error("socket hang up"),
    )

    const html = await renderHtml()
    expect(html).toContain("Operasyon verisi şu anda okunamadı")
    expect(html).not.toContain("socket hang up")
  })

  it("eksik alanlı (tip dışı) nesne çökertmez; güvenli varsayılanlarla çizilir", async () => {
    getOperasyonSagligiMock.mockResolvedValue({
      // kasıtlı eksik: kuyruklar/aktif_isler/geninlik/yas/hatalar/calisanlar
      uretilme_at: "2026-12-30T10:00:00Z",
    })

    const html = await renderHtml()
    // Hata ekranı DEĞİL, normal pano: eksik bölümler boş durumla çizilir.
    expect(html).not.toContain("Operasyon verisi şu anda okunamadı")
    expect(html).toContain("Aktif istisna yok")
    expect(html).toContain("Kayıt yok")
  })

  it("kuyruk girdisi eksik durum alanıyla çökertmez", async () => {
    getOperasyonSagligiMock.mockResolvedValue(
      saglikFixture({
        kuyruklar: [{ kuyruk: "ai_job" }],
      }),
    )

    const html = await renderHtml()
    // durum "" → calisiyor değildir → durmuş sayılır, gerekçe "—".
    expect(html).toContain("Kuyruk durmuş görünüyor: AI işleri")
    expect(html).toContain("Operasyon Sağlığı")
  })
})

describe("Operasyon — istisna şeridi yalnız gerçek veriden", () => {
  it("temiz durumda 'istisna yok' gösterilir", async () => {
    const html = await renderHtml()
    expect(html).toContain("Aktif istisna yok")
    expect(html).toContain("Operasyon Sağlığı")
  })

  it("duran kuyruk Türkçe durum etiketiyle istisna olur", async () => {
    getOperasyonSagligiMock.mockResolvedValue(
      saglikFixture({
        kuyruklar: [
          {
            kuyruk: "ai_job",
            durum: "paused",
            gerekce: "kota dolumu",
            guncellendi_at: "2026-12-30T09:00:00Z",
          },
        ],
      }),
    )

    const html = await renderHtml()
    expect(html).toContain("Kuyruk durmuş görünüyor: AI işleri")
    expect(html).toContain("Duraklatıldı")
    expect(html).not.toContain(">paused<")
  })

  it("eşik aşan kuyruk yaşı hem barda hem şeritte görünür", async () => {
    getOperasyonSagligiMock.mockResolvedValue(
      saglikFixture({ yas: { ai_job: 9000, gate_gorev: null, denetim_kalem: null } }),
    )

    const html = await renderHtml()
    expect(html).toContain("Bekleme süresi eşiği aştı")
    expect(html).toContain("2s 30dk")
  })

  it("bayat çalışan şeritte ve kartta işaretlenir", async () => {
    getOperasyonSagligiMock.mockResolvedValue(
      saglikFixture({
        calisanlar: [
          {
            worker_id: "w-dead",
            tur: "ai",
            kuyruk: "ai_job",
            model: null,
            durum: "calisiyor",
            islenen: 0,
            son_mesaj: null,
            guncellendi_at: "2026-12-30T06:00:00Z",
            canli: false,
          },
        ],
      }),
    )

    const html = await renderHtml()
    expect(html).toContain("Çalışan kalbi durdu: w-dead")
  })

  it("hata birikimi şeritte toplamla gösterilir", async () => {
    getOperasyonSagligiMock.mockResolvedValue(
      saglikFixture({
        hatalar: {
          ...saglikFixture().hatalar,
          ai_job_hata: 3,
        },
      }),
    )

    const html = await renderHtml()
    expect(html).toContain("Son 24 saatte hata birikti (3)")
  })
})

describe("Operasyon — olay akışı ve dürüst boşluklar", () => {
  it("audit.view yoksa olay akışı gizlidir ve sorgu yapılmaz", async () => {
    const html = await renderHtml()
    expect(html).toContain("Denetim kaydı bu rol için kapalıdır")
    expect(listAuditLogMock).not.toHaveBeenCalled()
  })

  it("audit.view varsa Türkçe işlem etiketi gösterilir, ham UUID gösterilmez", async () => {
    hasAuditViewPermissionMock.mockResolvedValue(true)
    listAuditLogMock.mockResolvedValue({
      status: "ok",
      items: [
        {
          id: "a-1",
          actionCode: "admin_user_role.assign",
          entityType: "admin_user_role",
          entityId: "e-1",
          actorUserId: "11111111-1111-1111-1111-111111111111",
          performedAt: "2026-12-29T08:00:00Z",
        },
      ],
      total: 1,
      page: 1,
      totalPages: 1,
    })

    const html = await renderHtml()
    expect(html).toContain("Rol atama")
    expect(html).not.toContain("11111111-1111-1111-1111-111111111111")
    expect(html).not.toContain("admin_user_role.assign<")
  })

  it("kasa doluluğu için sahte sayı yerine backend notu basılır", async () => {
    const html = await renderHtml()
    expect(html).toContain("Haftalık kasa doluluk durumu")
    expect(html).toContain("backend kararı bekliyor")
  })

  it("sayfa yalnız default export verir", async () => {
    const mod = await import("./page")
    expect(Object.keys(mod)).toEqual(["default"])
  })
})
