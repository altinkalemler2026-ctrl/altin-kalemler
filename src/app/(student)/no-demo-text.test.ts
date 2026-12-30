/**
 * AK-19 koruma testi — AK-15 prototipinin üretim sızıntısı yasağı.
 *
 * - Öğrenci üretim kaynaklarında (testler hariç) "DEMO" işaretçisi
 *   bulunamaz (prototip DEMO damgaları / örnek veri etiketleri).
 * - src/, preview/ak1* prototip dosyalarını import edemez.
 * - Kullanılmayan ikinci navigasyon (StudentNav) geri dönmemeli.
 */

import { readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"

import { describe, expect, it } from "vitest"

const SRC = path.resolve(process.cwd(), "src")

function collectSourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) {
      out.push(...collectSourceFiles(full))
    } else if (/\.(tsx|ts)$/.test(entry) && !/\.(test)\.(tsx|ts)$/.test(entry)) {
      out.push(full)
    }
  }
  return out
}

describe("Üretimde prototip sızıntısı yok", () => {
  const files = collectSourceFiles(SRC)

  it("öğrenci üretim kaynaklarında DEMO işareti yok", () => {
    const offenders = files
      .filter((f) => f.includes(`${path.sep}student${path.sep}`) || f.includes("(student)"))
      .filter((f) => readFileSync(f, "utf8").includes("DEMO"))
      .map((f) => path.relative(SRC, f))
    expect(offenders).toEqual([])
  })

  it("hiçbir kaynak preview/ak1* prototipini import etmiyor", () => {
    const offenders = files
      .filter((f) => /preview\/ak1/.test(readFileSync(f, "utf8")))
      .map((f) => path.relative(SRC, f))
    expect(offenders).toEqual([])
  })

  it("eski StudentNav bileşeni kaldırıldı (tek navigasyon: AkademiNav)", () => {
    expect(
      files.some((f) => f.endsWith(path.join("student", "StudentNav.tsx")))
    ).toBe(false)
  })
})
