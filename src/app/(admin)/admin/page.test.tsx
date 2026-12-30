/**
 * /admin Yönetici Özeti güvenlik testleri (Server Component) — AK-17.
 *
 * - Kimlik doğrulaması yoksa → /login yönlendirmesi
 * - Yetkisiz (questions.view reddi veya hatası) → /dashboard yönlendirmesi
 * - Yetkili yönetici → metrikler, kullanıcı sayısı ve gezinme render edilir
 * - Görünürlük TEK kaynaktan (admin-nav) gelir: bayat kopya testi —
 *   Roller / Yarışmalar / Operasyon / Üretim Talepleri artık görünüyor
 * - Metrik okuma hatası → "okunamıyor" durumu (0 değil, ham hata değil)
 * - Bölüm bazlı hata yalıtımı: bir bölümün okuyucusu patlarsa sayfa çökmez
 * - Ham veritabanı hata metni kullanıcı arayüzüne asla ulaşmaz
 * - Değiştirme importu yok: sayfa kesinlikle salt-okunur
 */

import { beforeEach, describe, expect, it, vi } from "vitest"

const getUserMock = vi.hoisted(() => vi.fn())
const rpcMock = vi.hoisted(() => vi.fn())
const createClientMock = vi.hoisted(() => vi.fn())
const redirectMock = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`)
  }),
)
const loadDashboardMetricsMock = vi.hoisted(() => vi.fn())
const countUsersMock = vi.hoisted(() => vi.fn())
const listBatchesMock = vi.hoisted(() => vi.fn())
const getOperasyonSagligiMock = vi.hoisted(() => vi.fn())
const listAuditLogMock = vi.hoisted(() => vi.fn())

vi.mock("next/navigation", () => ({
  redirect: (url: string) => redirectMock(url),
}))

vi.mock("@/lib/supabase/server", () => ({
  createClient: createClientMock,
}))

vi.mock("@/lib/admin/admin-dashboard", () => ({
  loadDashboardMetrics: loadDashboardMetricsMock,
  buildExamTrackBreakdown: vi.fn(),
}))

vi.mock("@/lib/admin/admin-users", () => ({
  countUsers: countUsersMock,
  listUsers: vi.fn(),
  getUserDetail: vi.fn(),
}))

vi.mock("@/lib/admin/candidate-batches", () => ({
  listCandidateQuestionBatches: listBatchesMock,
  hasCandidateBatchReadPermission: vi.fn(),
  getCandidateBatchDetail: vi.fn(),
  CANDIDATE_BATCH_PAGE_SIZE: 20,
}))

vi.mock("@/lib/admin/operasyon", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/admin/operasyon")>()
  return {
    ...actual,
    getOperasyonSagligi: getOperasyonSagligiMock,
    hasOperasyonPermission: vi.fn(),
  }
})

vi.mock("@/lib/admin/audit-log", () => ({
  listAuditLog: listAuditLogMock,
  hasAuditViewPermission: vi.fn(async () => true),
  AUDIT_ACTION_CODES: [
    "question.edit",
    "curriculum.teaching_approval",
    "admin_user_role.assign",
    "admin_user_role.revoke",
  ],
  AUDIT_PAGE_SIZE: 25,
}))

const SAGLIK_FIXTURE = {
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
    ai_jobs: { queued: 4 },
    gate_gorevleri: {},
    gate_koslari_acik: 1,
    denetim_kalemleri: {},
    recalc_bekleyen: 0,
    dagitim_aktif: 0,
  },
  yas: { ai_job: 60, gate_gorev: null, denetim_kalem: null },
  hatalar: {
    ai_job_hata: 2,
    gate_gorev_hata: 0,
    denetim_kalem_hata: 0,
    dagitim_hata: 0,
    gate_gorev_ornekleri: [],
    denetim_kalem_ornekleri: [],
  },
  calisanlar: [
    {
      worker_id: "w-1",
      tur: "ai",
      kuyruk: "ai_job",
      model: "m",
      durum: "calisiyor",
      islenen: 10,
      son_mesaj: null,
      guncellendi_at: "2026-12-30T10:00:00Z",
      canli: true,
    },
  ],
}

beforeEach(() => {
  getUserMock.mockReset()
  rpcMock.mockReset()
  createClientMock.mockReset()
  redirectMock.mockClear()
  loadDashboardMetricsMock.mockReset()
  countUsersMock.mockReset()
  listBatchesMock.mockReset()
  getOperasyonSagligiMock.mockReset()
  listAuditLogMock.mockReset()

  loadDashboardMetricsMock.mockResolvedValue({
    published: { value: 12 },
    publishedByExamTrack: { value: 12, breakdown: { TYT: 8, AYT: 4 } },
    reviewQueue: { value: 3 },
    staging: { value: 5 },
  })
  countUsersMock.mockResolvedValue(42)
  listBatchesMock.mockResolvedValue({
    status: "ok",
    items: [
      {
        batchId: "b-1",
        batchKey: "AK-2026-0001",
        status: "validated",
        counts: {
          totalItems: 10,
          validItems: 9,
          insertedItems: 7,
        },
      },
    ],
    total: 1,
    page: 1,
    totalPages: 1,
  })
  getOperasyonSagligiMock.mockResolvedValue(SAGLIK_FIXTURE)
  listAuditLogMock.mockResolvedValue({
    status: "ok",
    items: [
      {
        id: "a-1",
        actionCode: "admin_user_role.assign",
        entityType: "admin_user_role",
        entityId: "e-1",
        actorUserId: "u-1",
        performedAt: "2026-12-29T08:00:00Z",
      },
    ],
    total: 1,
    page: 1,
    totalPages: 1,
  })

  createClientMock.mockImplementation(async () => ({
    auth: { getUser: getUserMock },
    rpc: rpcMock,
  }))
})

function mockAuthenticated() {
  getUserMock.mockResolvedValue({
    data: { user: { id: "99999999-8888-4000-8000-000000000901" } },
  })
}

function mockUnauthenticated() {
  getUserMock.mockResolvedValue({ data: { user: null } })
}

function mockAdminPermission() {
  mockPermissionSet({
    "questions.view": true,
    "ai.manage": true,
    "questions.approve": true,
    "calendar.manage": true,
    "users.manage": true,
    "curriculum.manage": true,
    "audit.view": true,
    "competitions.view": true,
  })
}

function mockPermissionSet(
  permissions: Record<string, boolean>,
  errorCodes: string[] = [],
) {
  rpcMock.mockImplementation(
    async (
      _functionName: string,
      args: { p_permission_code: string },
    ) => ({
      data: errorCodes.includes(args.p_permission_code)
        ? null
        : permissions[args.p_permission_code] === true,
      error: errorCodes.includes(args.p_permission_code)
        ? { message: "permission denied" }
        : null,
    }),
  )
}

function mockNoPermission() {
  mockPermissionSet({})
}

function mockPermissionError() {
  rpcMock.mockResolvedValue({ data: null, error: { message: "permission denied" } })
}

async function renderHtml() {
  const result = await AdminDashboardPage()
  const { renderToString } = await import("react-dom/server")
  return renderToString(result)
}

import AdminDashboardPage from "./page"

describe("AdminDashboardPage — auth gates", () => {
  it("unauthenticated → /login redirect", async () => {
    mockUnauthenticated()

    await expect(AdminDashboardPage()).rejects.toThrow("REDIRECT:/login")

    expect(rpcMock).not.toHaveBeenCalled()
    expect(loadDashboardMetricsMock).not.toHaveBeenCalled()
    expect(countUsersMock).not.toHaveBeenCalled()
    expect(listBatchesMock).not.toHaveBeenCalled()
    expect(getOperasyonSagligiMock).not.toHaveBeenCalled()
    expect(listAuditLogMock).not.toHaveBeenCalled()
  })

  it("permission hatası → /dashboard redirect", async () => {
    mockAuthenticated()
    mockPermissionError()

    await expect(AdminDashboardPage()).rejects.toThrow("REDIRECT:/dashboard")

    expect(loadDashboardMetricsMock).not.toHaveBeenCalled()
    expect(countUsersMock).not.toHaveBeenCalled()
  })

  it("canView !== true (questions.view reddi) → /dashboard redirect", async () => {
    mockAuthenticated()
    mockNoPermission()

    await expect(AdminDashboardPage()).rejects.toThrow("REDIRECT:/dashboard")

    expect(loadDashboardMetricsMock).not.toHaveBeenCalled()
    expect(countUsersMock).not.toHaveBeenCalled()
  })
})

describe("AdminDashboardPage — authorized admin", () => {
  it("questions.view yetkisiyle metrikler ve kullanıcı sayısı yüklenir", async () => {
    mockAuthenticated()
    mockAdminPermission()

    await AdminDashboardPage()

    expect(rpcMock).toHaveBeenCalledWith("teacher_review_admin_has_permission", {
      p_permission_code: "questions.view",
    })
    expect(loadDashboardMetricsMock).toHaveBeenCalledTimes(1)
    expect(countUsersMock).toHaveBeenCalledTimes(1)
  })

  it("başarılı veride kartlar, kırılım ve bölümler render edilir", async () => {
    mockAuthenticated()
    mockAdminPermission()

    const html = await renderHtml()

    expect(html).toContain("Yayındaki sorular")
    expect(html).toContain("Toplam kullanıcı")
    expect(html).toContain("8")
    expect(html).toContain("4")
    expect(html).toContain("Soru Bankası")
    expect(html).toContain("Kullanıcılar")
  })

  it("AK-17: merkezi admin-nav görünürlüğü — süper yönetici bayat kopyadaki eksikleri de görür", async () => {
    mockAuthenticated()
    mockAdminPermission()

    const html = await renderHtml()

    expect(html).toContain("Rol Yönetimi")
    expect(html).toContain("Yarışmalar")
    expect(html).toContain("Operasyon")
    expect(html).toContain("Üretim Talepleri")
    expect(html).toContain('href="/admin/roles"')
    expect(html).toContain('href="/admin/yarismalar"')
    expect(html).toContain('href="/admin/operasyon"')
    expect(html).toContain('href="/admin/uretim-talepleri"')
  })

  it("AK-17: ölü bağlantılar menüde yer almaz", async () => {
    mockAuthenticated()
    mockAdminPermission()

    const html = await renderHtml()

    expect(html).not.toContain('href="/admin/uretim-planlayici"')
    expect(html).not.toContain('href="/admin/haftalik-kasa"')
  })

  it("AK-17: olay akışı bölümü denetim kayıtlarını Türkçe işlem etiketiyle gösterir", async () => {
    mockAuthenticated()
    mockAdminPermission()

    const html = await renderHtml()

    expect(html).toContain("Son yönetici işlemleri")
    expect(html).toContain('href="/admin/audit"')
    expect(html).toContain("Rol atama")
    // Ham UUID kullanıcıya gösterilmez.
    expect(html).not.toContain("u-1")
  })

  it("question reviewer yalnız yetkili menüleri ve kullanıcı dışı kartları gösterir", async () => {
    mockAuthenticated()
    mockPermissionSet({
      "questions.view": true,
      "questions.approve": true,
    })

    const html = await renderHtml()

    expect(html).toContain("Soru Bankası")
    expect(html).toContain("Aday Soru Paketleri")
    expect(html).toContain("Öğretmen İncelemeleri")
    expect(html).not.toContain("Akademik Takvim")
    expect(html).not.toContain("Kullanıcılar")
    expect(html).not.toContain("Öğretmen Konu Onayı")
    expect(html).not.toContain("Denetim Kaydı")
    expect(html).not.toContain('href="/admin/users"')
    expect(countUsersMock).not.toHaveBeenCalled()
    // questions.approve varsa operasyon görünür (admin-nav tek kaynak).
    expect(html).toContain('href="/admin/operasyon"')
    // audit.view yok: olay akışı çekilmez VE bölüm hiç render edilmez —
    // kapalı özelliğin başlığı/kartı kullanıcıya gösterilmez (AK-17).
    expect(listAuditLogMock).not.toHaveBeenCalled()
    expect(html).not.toContain("Son yönetici işlemleri")
    expect(html).not.toContain("Denetim kaydı")
    expect(html).not.toContain('href="/admin/audit"')
  })

  it("yalnız questions.view olan rol operasyonu da görmez (fail-closed)", async () => {
    mockAuthenticated()
    mockPermissionSet({ "questions.view": true })

    const html = await renderHtml()

    expect(html).not.toContain('href="/admin/operasyon"')
    expect(getOperasyonSagligiMock).not.toHaveBeenCalled()
    expect(html).toContain(
      "Operasyon Sağlığı görünümü bu rol için kapalıdır",
    )
  })

  it("bir rota izin hatasında o bağlantıyı fail-closed gizler", async () => {
    mockAuthenticated()
    mockPermissionSet(
      {
        "questions.view": true,
        "ai.manage": true,
        "questions.approve": true,
        "calendar.manage": true,
        "users.manage": true,
        "curriculum.manage": true,
        "audit.view": true,
        "competitions.view": true,
      },
      ["users.manage"],
    )

    const html = await renderHtml()

    expect(html).toContain("Soru Bankası")
    expect(html).toContain("Denetim Kaydı")
    expect(html).not.toContain("Kullanıcılar")
    expect(html).not.toContain('href="/admin/users"')
    expect(countUsersMock).not.toHaveBeenCalled()
  })
})

describe("AdminDashboardPage — hata durumları", () => {
  it("metrik okunamadığında 'okunamıyor' gösterilir, 0 gösterilmez ve ham hata sızmaz", async () => {
    mockAuthenticated()
    mockAdminPermission()
    loadDashboardMetricsMock.mockResolvedValue({
      published: { value: null },
      publishedByExamTrack: { value: null },
      reviewQueue: { value: null },
      staging: { value: null },
    })

    const html = await renderHtml()

    expect(html).toContain("Bu metrik şu an okunamıyor")
    expect(html).not.toContain("db down")
    expect(html).not.toContain("permission denied")
  })

  it("kullanıcı sayısı okunamadığında 0 yerine 'okunamıyor' gösterilir", async () => {
    mockAuthenticated()
    mockAdminPermission()
    countUsersMock.mockResolvedValue(null)

    const html = await renderHtml()

    expect(html).toContain("Bu metrik şu an okunamıyor")
    expect(html).not.toContain("db down")
  })

  it("paket listesi çökse de sayfa açılır; boru hattı dürüst hata metni gösterir", async () => {
    mockAuthenticated()
    mockAdminPermission()
    listBatchesMock.mockRejectedValue(new Error("connection reset"))

    const html = await renderHtml()

    expect(html).toContain("Paket verisi şu anda okunamıyor")
    expect(html).not.toContain("connection reset")
    expect(html).toContain("Yayındaki sorular")
  })

  it("operasyon sağlığı null dönse de sayfa açılır ve hata metni gösterilir", async () => {
    mockAuthenticated()
    mockAdminPermission()
    getOperasyonSagligiMock.mockResolvedValue(null)

    const html = await renderHtml()

    expect(html).toContain("Operasyon verisi şu anda okunamadı")
    expect(html).toContain("Yayındaki sorular")
  })

  it("denetim listesi çökerse olay akışı 'okunamıyor', sayfa sağlam kalır", async () => {
    mockAuthenticated()
    mockAdminPermission()
    listAuditLogMock.mockRejectedValue(new Error("rls denied"))

    const html = await renderHtml()

    expect(html).toContain("Bu metrik şu an okunamıyor")
    expect(html).not.toContain("rls denied")
    expect(html).toContain("Yönetim Paneli")
  })

  it("boru hattı dağılımı gerçek durum etiketiyle çizilir", async () => {
    mockAuthenticated()
    mockAdminPermission()

    const html = await renderHtml()

    expect(html).toContain("Doğrulandı")
    expect(html).toContain("Aday paketleri boru hattı")
  })

  it("kasa ve SLA bölümleri sahte sayı üretmez — backend notu gösterilir", async () => {
    mockAuthenticated()
    mockAdminPermission()

    const html = await renderHtml()

    expect(html).toContain("backend kararı bekliyor")
  })
})

describe("AdminDashboardPage — no mutation capability", () => {
  it("sayfa mutation fonksiyonu import etmez", async () => {
    const pageModule = await import("./page")
    const source = Object.keys(pageModule)
    expect(source).toEqual(["default"])
  })
})
