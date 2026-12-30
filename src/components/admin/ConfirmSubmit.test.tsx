/**
 * ConfirmSubmit SSR sözleşmesi testi (AK-17).
 *
 * Sunucu render'ında bileşen YALNIZ ilk adım düğmesini basar:
 * - o düğme type="submit" DEĞİLDİR (form göndermez);
 * - onay/iptal düğmeleri ve name/value taşıyan submit yalnız kuşatma
 *   (arm) sonrasında vardır — renderToString anlık görüntüsünde asla
 *   bulunmaz. Böylece sunucu tarafında tek tıkla yıkıcı gönderim
 *   imkânsızdır.
 */

import { describe, expect, it } from "vitest"
import { renderToString } from "react-dom/server"

import ConfirmSubmit from "./ConfirmSubmit"

describe("ConfirmSubmit — SSR başlangıç durumu", () => {
  it("ilk adımda type='button' düğmesi render eder, submit yok", async () => {
    const html = renderToString(
      <ConfirmSubmit
        name="decision"
        value="rejected"
        label="Reddet"
        confirmLabel="Reddi Onayla"
        danger
      />,
    )

    expect(html).toContain("Reddet")
    expect(html).toContain('type="button"')
    expect(html).not.toContain('type="submit"')
    expect(html).not.toContain('value="rejected"')
    expect(html).not.toContain("Reddi Onayla")
    expect(html).not.toContain("Emin misiniz?")
  })
})
