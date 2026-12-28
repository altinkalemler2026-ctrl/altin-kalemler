/**
 * UretimTalepDetayView — bileşen düzeyi fixture testleri.
 * Kişisel veri YOK; tüm değerler sentetik (örnek UUID/sayılar).
 * ADMIN-INTEGRATION-02: dolu detay durumu (gerçek kayıt olmadan)
 * burada bileşen düzeyinde sınanır; günlük DB'de test talebi OLUŞTURULMAZ.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import UretimTalepDetayView, {
  requestStatusEtiket,
} from "./UretimTalepDetayView";
import type { UretimTalepSatiri } from "@/lib/admin/uretim-talepleri";

const SENTETIK_UYARI =
  "Gerçek üretim sağlayıcısı yapılandırılmamış. Üretim başlatma için sağlayıcı seçimi ve güvenli anahtar girişi ayrı onay gerektirir.";

function satir(uzerine: Partial<UretimTalepSatiri> = {}): UretimTalepSatiri {
  return {
    requestId: "00000000-0000-4000-8000-0000000000aa",
    requestStatus: "approved",
    requestedQuantity: 5,
    generatedCount: 4,
    producerType: "internal_ai",
    dispatchMode: "internal_ai",
    dispatchId: "00000000-0000-4000-8000-0000000000bb",
    dispatchStatus: "dispatched",
    dispatchRequested: 5,
    dispatchInserted: 4,
    dispatchInvalid: 1,
    dispatchDuplicate: 0,
    aiJobId: "00000000-0000-4000-8000-0000000000cc",
    aiJobStatus: "queued",
    aiJobAttempts: 0,
    aiJobErrorCode: null,
    batchId: null,
    batchCount: 0,
    lastErrorMessage: null,
    createdAt: "2026-10-25T00:00:00Z",
    updatedAt: "2026-10-25T00:00:00Z",
    ...uzerine,
  };
}

describe("UretimTalepDetayView — dolu detay (fixture, sentetik)", () => {
  it("dolu satırda kapsam/üretim alanları ve sayaçlar gerçek değerlerle görünür", () => {
    render(
      <UretimTalepDetayView
        row={satir()}
        providerConfigured={false}
        providerMessage={SENTETIK_UYARI}
      />,
    );
    expect(screen.getByText("Kapsam ve üretim")).toBeTruthy();
    expect(screen.getByText("Dahili AI üretici")).toBeTruthy();
    // İstenen 5 / alınan (4+1+0)=5 / kalan 0
    expect(screen.getByText("5 / 5 / 0")).toBeTruthy();
    expect(screen.getByText("Üretilen (aday)")).toBeTruthy();
    expect(screen.getByText("4")).toBeTruthy();
    // dispatch sayaçları satırı
    expect(screen.getByText(/istenilen 5 · yerleşen 4 · geçersiz 1 · mükerrer 0/)).toBeTruthy();
    // iş denemeleri
    expect(screen.getByText(/0 \/ 3$/)).toBeTruthy();
  });

  it("eksik/bilinmeyen değerler sıfır veya başarılı GÖSTERİLMEZ; '—' ve Bilinmiyor görünür", () => {
    render(
      <UretimTalepDetayView
        row={satir({
          producerType: null,
          dispatchMode: null,
          requestedQuantity: null,
          requestStatus: null,
          dispatchStatus: null,
          aiJobStatus: null,
        })}
        providerConfigured={false}
        providerMessage={SENTETIK_UYARI}
      />,
    );
    // Üretici ve dağıtım modu için iki ayrı "Bilinmiyor" — getAllText ile doğrula
    const bilinmiyor = screen.getAllByText("Bilinmiyor");
    expect(bilinmiyor.length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("— / 5 / 0")).toBeTruthy(); // istenen yok → '—'
    // pill'lerde '—' (dispatch + iş): 2 adet
    expect(screen.getAllByText("—").length).toBe(2);
  });

  it("sağlayıcı yapılandırılmamışsa uyarı açık görünür (sınırsız/çalışır iddiası yok)", () => {
    render(
      <UretimTalepDetayView
        row={satir()}
        providerConfigured={false}
        providerMessage={SENTETIK_UYARI}
      />,
    );
    expect(screen.getByText(SENTETIK_UYARI)).toBeTruthy();
  });

  it("sağlayıcı yapılandırılmışsa uyarı görünmez", () => {
    render(
      <UretimTalepDetayView
        row={satir()}
        providerConfigured={true}
        providerMessage="Sağlayıcı yapılandırması mevcut."
      />,
    );
    expect(screen.queryByText(SENTETIK_UYARI)).toBeNull();
  });

  it("teknik hata ayrı ve alert olarak görünür; içerik reddi ile karışmaz", () => {
    render(
      <UretimTalepDetayView
        row={satir({
          requestStatus: "failed",
          lastErrorMessage: "sentetik teknik hata mesajı",
          aiJobErrorCode: "provider_unconfigured",
        })}
        providerConfigured={false}
        providerMessage={SENTETIK_UYARI}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("sentetik teknik hata mesajı");
    expect(screen.getByText("Başarısız")).toBeTruthy();
  });

  it("harici üretim (external_batch) ayrı gösterilir", () => {
    render(
      <UretimTalepDetayView
        row={satir({ producerType: "external_batch", dispatchMode: "external_batch" })}
        providerConfigured={false}
        providerMessage={SENTETIK_UYARI}
      />,
    );
    expect(screen.getByText("Harici üretici (toplu paket)")).toBeTruthy();
    expect(screen.getByText("Harici üretim")).toBeTruthy();
  });

  it("paket bağlantısı: 0 pakette 'yok', 1+ pakette 'bağlı'", () => {
    const { rerender } = render(
      <UretimTalepDetayView row={satir({ batchCount: 0 })} providerConfigured={false} providerMessage={SENTETIK_UYARI} />,
    );
    // Pill bileşeni label + status ayrı elemanlarda; textContent ile ara
    const paketPill = screen.getByText(/^Paket/).parentElement;
    expect(paketPill?.textContent).toContain("yok");
    rerender(
      <UretimTalepDetayView row={satir({ batchCount: 2 })} providerConfigured={false} providerMessage={SENTETIK_UYARI} />,
    );
    const paketPill2 = screen.getByText(/^Paket/).parentElement;
    expect(paketPill2?.textContent).toContain("bağlı");
  });

  it("üretilen (aday) doğrulanmış kaynaktan beslenir: üst blok 1 derken alt blok kolon 0 göstermez", () => {
    render(
      <UretimTalepDetayView
        row={satir({ generatedCount: 0 })}
        uretilenAday={1}
        providerConfigured={false}
        providerMessage={SENTETIK_UYARI}
      />,
    );
    expect(screen.getByText("Üretilen (aday)")).toBeTruthy();
    // doğrulanmış değer (canlı aday bağundan gelen 1) kolonun (0) önüne geçer
    expect(screen.getByText("1")).toBeTruthy();
    expect(screen.queryByText(/^0$/)).toBeNull();
  });

  it("henüz aday gelmemiş talep her iki kaynakta da 0 gösterir", () => {
    render(
      <UretimTalepDetayView
        row={satir({ generatedCount: 0, dispatchInserted: 0, dispatchInvalid: 0, dispatchDuplicate: 0 })}
        uretilenAday={0}
        providerConfigured={false}
        providerMessage={SENTETIK_UYARI}
      />,
    );
    expect(screen.getByText("Üretilen (aday)")).toBeTruthy();
    expect(screen.getByText(/^0$/)).toBeTruthy();
  });

  it("170 doğrulanmış değeri yoksa (eski kurulum) kolon değerine düşülür", () => {
    render(
      <UretimTalepDetayView
        row={satir({ generatedCount: 2 })}
        uretilenAday={null}
        providerConfigured={false}
        providerMessage={SENTETIK_UYARI}
      />,
    );
    expect(screen.getByText("2")).toBeTruthy();
  });

  it("insan bekleme durumu (awaiting_human_approval) ayrı etiketle görünür", () => {
    render(
      <UretimTalepDetayView
        row={satir({ requestStatus: "awaiting_human_approval" })}
        providerConfigured={false}
        providerMessage={SENTETIK_UYARI}
      />,
    );
    expect(screen.getByText("İnsan onayı bekliyor")).toBeTruthy();
  });

  it("requestStatusEtiket bilinmeyen durumu uydurmaz", () => {
    expect(requestStatusEtiket(null)).toBe("Bilinmiyor");
    expect(requestStatusEtiket("sentetik_durum")).toBe("sentetik_durum");
  });
});
