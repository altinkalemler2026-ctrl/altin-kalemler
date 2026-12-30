/**
 * AK-17 — Ölü bağlantı / rota varlığı testleri.
 *
 * Denetim bulgusu: menü tanımlarında hedefi olmayan ("hayalet") rotalar
 * vardı (Üretim Planlayıcı, Haftalık Kasa) ve Üretim Talepleri liste
 * sayfası yoktu. Bu test regresyonu kalıcı olarak kilitler:
 *  1) ADMIN_NAV_ITEMS'ın her href'i gerçek bir App Router rotasına çıkar;
 *  2) kaynak kodda (statik dizilerde) var olmayan /admin rotasına giden
 *     hiçbir bağlantı kalmaz;
 *  3) kaldırılan hayalet rotalar kaynakta hiçbir yerde anılmaz.
 *
 * Test salt-okunur dosya sistemi taramasıdır; ağ/Supabase gerekmez.
 */

import { readFileSync, readdirSync, existsSync, statSync } from "node:fs"
import { join, relative } from "node:path"

import { describe, expect, it } from "vitest"

import { ADMIN_NAV_ITEMS } from "./admin-panel-messages"

const ADMIN_APP_ROOT = "src/app/(admin)"
const ADMIN_DIR = join(ADMIN_APP_ROOT, "admin")
const SRC_ROOT = "src"

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else if (/\.(tsx|ts)$/.test(entry) && !entry.includes(".test."))
      out.push(full)
  }
  return out
}

/** href → rota dizini; route.ts ve dinamik [param] segmentlerini de tanır. */
function routeExists(href: string): boolean {
  const clean = href.split("?")[0].replace(/\/$/, "")
  const base = clean === "/admin" ? ADMIN_DIR : join(ADMIN_DIR, clean.replace(/^\/admin\/?/, ""))
  if (existsSync(join(base, "page.tsx")) || existsSync(join(base, "page.ts")))
    return true
  // /admin/x/abc → /admin/x/[id] dinamik rotası olabilir
  const segs = clean.split("/").filter(Boolean) // ["admin", ...]
  if (segs.length >= 3) {
    const parent = join(ADMIN_DIR, ...segs.slice(1, -1))
    if (existsSync(parent)) {
      const dyn = readdirSync(parent).filter(
        (d) => d.startsWith("[") && existsSync(join(parent, d, "page.tsx")),
      )
      if (dyn.length > 0) return true
    }
  }
  return false
}

const sourceFiles = walk(SRC_ROOT)

function staticAdminHrefs(): Array<{ file: string; href: string }> {
  const found: Array<{ file: string; href: string }> = []
  for (const file of sourceFiles) {
    const src = readFileSync(file, "utf8")
    for (const m of src.matchAll(/href="(\/admin[^"]*)"/g)) {
      found.push({ file, href: m[1] })
    }
  }
  return found
}

describe("admin-nav rota sözleşmesi — AK-17", () => {
  it("menüdeki her href gerçek bir rotaya gider", () => {
    const broken = ADMIN_NAV_ITEMS.filter((item) => !routeExists(item.href))
    expect(
      broken.map((b) => `${b.title} → ${b.href}`),
    ).toEqual([])
  })

  it("menü hedefleri benzersizdir", () => {
    const hrefs = ADMIN_NAV_ITEMS.map((i) => i.href)
    expect(new Set(hrefs).size).toBe(hrefs.length)
  })

  it("menü bağlantılarında UUID / ham enum / İngilizce kapı anahtarı yoktur", () => {
    for (const item of ADMIN_NAV_ITEMS) {
      expect(item.href).toMatch(/^\/admin(\/[a-z0-9-]+)*$/)
      expect(item.title.trim().length).toBeGreaterThan(0)
      expect(item.description.trim().length).toBeGreaterThan(0)
    }
  })

  it("istisnasız tüm statik /admin bağlantıları var olan rotaları hedefler", () => {
    const broken = staticAdminHrefs()
      .filter(({ href }) => !href.includes("${") && !routeExists(href))
      .map(({ file, href }) => `${relative(SRC_ROOT, file)} → ${href}`)
    expect(broken).toEqual([])
  })

  it("hayalet rotalar kaynakta hiçbir yerde rota olarak geçmez", () => {
    const ghosts = ["/admin/uretim-planlayici", "/admin/haftalik-kasa"]
    // Desen, ROUTE referansını hedefler: hayalet yol karakterinden sonra
    // kelime/tire karakteri gelmemelidir. Böylece href="/admin/...",
    // redirect("..."), revalidatePath("...") ve template kullanımlarının
    // TÜMÜ yakalanır; ancak modül yolu gibi başka bir kimlik
    // (ör. "@/lib/admin/uretim-planlayici-permissions" — izin kütüphanesi,
    // route değil) yanlış pozitif vermez. Gevşetme değildir: kontroller
    // yalnız rota-olarak-kullanım içindir ve önceki desenden daha doğrudur.
    const patterns = ghosts.map(
      (g) => new RegExp(g.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![-\\w])"),
    )
    const hits: string[] = []
    for (const file of sourceFiles) {
      const src = readFileSync(file, "utf8")
      patterns.forEach((re, i) => {
        if (re.test(src)) hits.push(`${relative(SRC_ROOT, file)} → ${ghosts[i]}`)
      })
    }
    expect(hits).toEqual([])
  })

  it("Üretim Talepleri liste rotası artık gerçekten var (ölü link düzeltmesi)", () => {
    expect(existsSync(join(ADMIN_DIR, "uretim-talepleri", "page.tsx"))).toBe(true)
  })

  it("admin grubunda loading.tsx ve error.tsx bulunur (AK-17 yükleme/hata kabuğu)", () => {
    expect(existsSync(join(ADMIN_DIR, "loading.tsx"))).toBe(true)
    expect(existsSync(join(ADMIN_DIR, "error.tsx"))).toBe(true)
  })
})
