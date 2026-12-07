/**
 * PlanCeoBolumu — izole fixture testi (177).
 * Senaryo: kayıtlı üretim sayacı 5, talebe bağlı benzersiz aday 3,
 * bunlardan denetimde kalan 2. RPC bu durumda uretilen=GREATEST(5,3)=5,
 * talebe_bagli_aday=3, denetimdeki_aday=2 üretir; panelin üç alanı da
 * AYNI ANDA 5 / 3 / 2 göstermelidir. Kişisel veri YOK; değerler sentetik.
 * Gerçek DB/panel kaydı kullanılmaz, hiçbir canlı kayıt değişmez.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({
  onaylaVeCEOyaGonderAction: vi.fn(),
  senkronizeCeoAction: vi.fn(),
}));

import PlanCeoBolumu from "./PlanCeoBolumu";
import type { TalepDetay170 } from "@/lib/admin/uretim-talepleri";

function detay(uzerine: Partial<TalepDetay170> = {}): TalepDetay170 {
  return {
    talep_id: "00000000-0000-4000-8000-0000000000aa",
    durum: "placing", // onay formu basılmasın — salt sayaçlar sınanıyor
    kasa_kodu: "9.Matematik.kolay.01",
    istenen: 200,
    uretilen: 5, // GREATEST(kayıtlı sayaç 5, bağlı 3) = 5
    talebe_bagli_aday: 3, // DISTINCT staging kaydı
    denetimdeki_aday: 2, // reddedilmiş/yerleşen hariç
    plan_inceleme_payi: 60,
    gorev_bekleyen: 0,
    gorev_toplam: 0,
    onaylanan: 0,
    reddedilen: 1,
    kasaya_yerlesen: 0,
    mevcut_uyelik: 140,
    ureatici_turu: "external_batch",
    dagitim_modu: "external_batch",
    gorevli_ogretmen: "Matematik Öğretmeni",
    onaylayan: null,
    onay_zamani: null,
    ceo_task_id: null,
    ceo_task_state: null,
    ceo_task_reason: null,
    ceo_task_linked_at: null,
    plan_rows: [],
    plan_notu: null,
    olustma: null,
    ...uzerine,
  };
}

function sayacDegeri(baslik: string): string {
  const baslikEl = screen.getByText(baslik);
  const kart = baslikEl.closest("div");
  if (!kart) throw new Error(`Sayaç kartı bulunamadı: ${baslik}`);
  return kart.textContent ?? "";
}

describe("PlanCeoBolumu — üç ayrık sayaç (177)", () => {
  it("kayıtlı sayaç 5, bağlı 3, denetimde 2 iken panel 5 / 3 / 2 gösterir", () => {
    render(<PlanCeoBolumu requestId="00000000-0000-4000-8000-0000000000aa" detay={detay()} />);

    expect(sayacDegeri("Üretilen")).toContain("5");
    expect(sayacDegeri("Talebe bağlı aday")).toContain("3");
    expect(sayacDegeri("Denetimdeki aday")).toContain("2");
  });

  it("GREATEST tavanı ile canlı bağlı sayı karışmaz: Üretilen kartı bağlı sayıyı (3) taşımaz", () => {
    render(<PlanCeoBolumu requestId="00000000-0000-4000-8000-0000000000aa" detay={detay()} />);

    const uretilen = sayacDegeri("Üretilen");
    // Kart tek sayı basar: 5; 3 veya 2 sızarsa alanlar karışmış demektir.
    expect(uretilen).not.toMatch(/\b3\b/);
    expect(uretilen).not.toMatch(/\b2\b/);
  });

  it("bağlı aday ile denetimdeki eşitken (filtre boş çalışırken) değerler yine ayrıdır", () => {
    render(
      <PlanCeoBolumu
        requestId="00000000-0000-4000-8000-0000000000aa"
        detay={detay({ uretilen: 3, talebe_bagli_aday: 3, denetimdeki_aday: 3, reddedilen: 0 })}
      />,
    );
    expect(sayacDegeri("Üretilen")).toContain("3");
    expect(sayacDegeri("Talebe bağlı aday")).toContain("3");
    expect(sayacDegeri("Denetimdeki aday")).toContain("3");
  });
});
