"use client"

import Link from "next/link"
import { useEffect, useRef, useState } from "react"
import { usePathname } from "next/navigation"

import { AkademiCrest } from "@/components/student/AkademiCrest"
import { ThemeSurface } from "@/lib/ui/theme-context"

/**
 * AK-18 — Akademi öğrenci navigasyonu.
 *
 * - Masaüstü (lg+): sabit sol yan panel; 1024-1279 arası yalnız ikon rayına
 *   daralır, xl ve üzerinde etiketler görünür.
 * - Telefon/tablet (<lg): üst başlık çubuğu + sabit alt navigasyon;
 *   altta sığmayan bölümler "Menü" çekmecesindedir (Esc ve dış tıklama kapatır).
 * - Her bağlantı gerçek bir rotaya gider; aktif rota aria-current ile işaretlenir.
 * - Dokunma hedefleri en az 44px (min-h-11 / min-h-14), klavye odağı görünür.
 */

type IconProps = { className?: string }

function BoardIcon({ className }: IconProps) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M7 9h10M7 13h7M7 17h4" />
    </svg>
  )
}

function BookIcon({ className }: IconProps) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 5a2 2 0 0 1 2-2h14v16H6a2 2 0 0 0-2 2z" />
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
    </svg>
  )
}

function BarsIcon({ className }: IconProps) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M5 20V12M11 20V4M17 20v-6" />
    </svg>
  )
}

function RepeatIcon({ className }: IconProps) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 12a9 9 0 1 0 3-6.7M3 4v5h5" />
    </svg>
  )
}

function TrophyIcon({ className }: IconProps) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 21h8m-4-4v4m-6-17h12v4a6 6 0 0 1-12 0z" />
      <path d="M6 6H3a3 3 0 0 0 3 3m12-3h3a3 3 0 0 1-3 3" />
    </svg>
  )
}

function StarIcon({ className }: IconProps) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3l2.5 5.5L20 9l-4 4 1 6-5-3-5 3 1-6-4-4 5.5-.5z" />
    </svg>
  )
}

function MedalIcon({ className }: IconProps) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="9" r="6" />
      <path d="M8.5 14.5L7 22l5-3 5 3-1.5-7.5" />
    </svg>
  )
}

function WardrobeIcon({ className }: IconProps) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4" y="3" width="16" height="18" rx="2" />
      <path d="M12 3v18M9 10h.01M15 10h.01" />
    </svg>
  )
}

function UserIcon({ className }: IconProps) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c1.5-4 5-5 8-5s6.5 1 8 5" />
    </svg>
  )
}

const NAV_ITEMS = [
  { href: "/dashboard", label: "Görev Panosu", Icon: BoardIcon },
  { href: "/training", label: "Bölümler", Icon: BookIcon },
  { href: "/ilerleme", label: "İlerleme", Icon: BarsIcon },
  { href: "/tekrar", label: "Tekrar", Icon: RepeatIcon },
  { href: "/competition", label: "Stadyum", Icon: TrophyIcon },
  { href: "/league", label: "Lig", Icon: StarIcon },
  { href: "/rozetler", label: "Rozetler", Icon: MedalIcon },
  { href: "/dolap", label: "Dolap", Icon: WardrobeIcon },
  { href: "/profile", label: "Öğrenci Kartı", Icon: UserIcon },
] as const

/** Alt navigasyonda doğrudan görünen birincil öğeler. */
const MOBILE_PRIMARY_HREFS = [
  "/dashboard",
  "/training",
  "/competition",
  "/league",
  "/profile",
] as const

const MOBILE_PRIMARY_ITEMS = NAV_ITEMS.filter((item) =>
  MOBILE_PRIMARY_HREFS.includes(item.href as (typeof MOBILE_PRIMARY_HREFS)[number])
)

/** Menü çekmecesine taşınan öğeler. */
const MORE_ITEMS = NAV_ITEMS.filter(
  (item) =>
    !MOBILE_PRIMARY_HREFS.includes(item.href as (typeof MOBILE_PRIMARY_HREFS)[number])
)

function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`)
}

const RAIL_LINK =
  "flex min-h-11 items-center justify-center gap-3 rounded-xl px-3 text-sm font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-300"

function railLinkClass(active: boolean): string {
  return active
    ? `${RAIL_LINK} bg-gold-500 text-navy-900`
    : `${RAIL_LINK} text-navy-100 hover:bg-navy-700 hover:text-white`
}

const BOTTOM_LINK =
  "flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 rounded-lg px-0.5 py-1 text-[11px] font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"

function bottomLinkClassBase(active: boolean): string {
  return `${BOTTOM_LINK} min-w-0 ${active ? "text-navy-900" : "text-ink-muted"}`
}

export default function AkademiNav({
  nickname,
  logout,
}: {
  nickname: string
  logout: () => Promise<void>
}) {
  const pathname = usePathname()
  const [menuOpen, setMenuOpen] = useState(false)
  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const menuPanelRef = useRef<HTMLDivElement>(null)

  // Çekmece açıkken: Esc kapatır (odak düğmeye döner), dış tıklama kapatır.
  useEffect(() => {
    if (!menuOpen) return

    function closeMenu() {
      setMenuOpen(false)
      menuButtonRef.current?.focus()
    }

    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault()
        closeMenu()
      }
    }

    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node
      if (menuPanelRef.current?.contains(target)) return
      if (menuButtonRef.current?.contains(target)) return
      closeMenu()
    }

    document.addEventListener("keydown", onKeyDown)
    document.addEventListener("pointerdown", onPointerDown)
    return () => {
      document.removeEventListener("keydown", onKeyDown)
      document.removeEventListener("pointerdown", onPointerDown)
    }
  }, [menuOpen])

  useEffect(() => {
    if (menuOpen) {
      menuPanelRef.current?.querySelector<HTMLAnchorElement>("a")?.focus()
    }
  }, [menuOpen])

  const isMoreActive = MORE_ITEMS.some((item) => isActive(pathname, item.href))

  return (
    <ThemeSurface>
      {/* Masaüstü / geniş tablet: sabit sol yan panel */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-20 flex-col gap-1 border-r border-navy-700 bg-navy-900 p-3 lg:flex xl:w-60">
        <span className="flex items-center gap-2 px-2 pb-3 pt-1">
          <AkademiCrest className="h-6 w-6 shrink-0 text-gold-300" />
          <span className="hidden text-xs font-black tracking-widest text-gold-300 xl:inline">
            AKADEMİ
          </span>
        </span>

        <nav aria-label="Akademi menüsü" className="flex flex-col gap-1">
          {NAV_ITEMS.map(({ href, label, Icon }) => {
            const active = isActive(pathname, href)
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={railLinkClass(active)}
              >
                <Icon className="h-5 w-5 shrink-0" />
                <span className="hidden xl:inline">{label}</span>
              </Link>
            )
          })}
        </nav>

        <form action={logout} className="mt-auto">
          <button
            type="submit"
            className={railLinkClass(false) + " text-left text-navy-100 hover:bg-navy-700 hover:text-white"}
          >
            <span aria-hidden="true" className="grid h-5 w-5 place-items-center">
              ⏻
            </span>
            <span className="hidden xl:inline">Çıkış Yap</span>
          </button>
        </form>
      </aside>

      {/* Telefon / küçük tablet: üst çubuk */}
      <header className="sticky top-0 z-40 border-b border-border bg-surface lg:hidden">
        <div className="flex items-center gap-2 px-4 py-2">
          <AkademiCrest className="h-6 w-6 shrink-0 text-teal-700" />
          <span className="text-base font-black text-navy-900">
            AKADEMİ
            <span className="block h-1 w-8 rounded-full bg-gold-500" aria-hidden="true" />
          </span>
          <span
            className="min-w-0 truncate text-sm text-ink-muted"
            aria-label={`Giriş yapan: ${nickname}`}
          >
            @{nickname}
          </span>
        </div>
      </header>

      {/* Telefon / küçük tablet: sabit alt navigasyon */}
      <nav
        aria-label="Akademi menüsü"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden"
      >
        <div className="flex items-stretch justify-around px-0.5 py-1">
          {MOBILE_PRIMARY_ITEMS.map(({ href, label, Icon }) => {
            const active = isActive(pathname, href)
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={bottomLinkClassBase(active)}
              >
                <Icon className="h-5 w-5" />
                <span className="flex min-h-5 items-center">{label}</span>
              </Link>
            )
          })}

          <div className="relative flex min-w-0 flex-1">
            <button
              ref={menuButtonRef}
              type="button"
              aria-haspopup="true"
              aria-expanded={menuOpen}
              aria-controls="akademi-menu-drawer"
              onClick={() => setMenuOpen((open) => !open)}
              className={`${bottomLinkClassBase(isMoreActive)} w-full cursor-pointer border-0 bg-transparent`}
            >
              <span aria-hidden="true" className="text-base leading-none">☰</span>
              <span className="flex min-h-5 items-center">Menü</span>
            </button>

            {menuOpen && (
              <div
                id="akademi-menu-drawer"
                ref={menuPanelRef}
                className="fixed inset-0 z-50 flex items-end justify-center bg-black/45"
              >
                <div className="w-full rounded-t-2xl border border-border bg-surface p-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] shadow-modal">
                  <p className="px-3 py-2 text-xs font-black uppercase tracking-widest text-ink-muted">
                    Akademi — diğer bölümler
                  </p>
                  {MORE_ITEMS.map(({ href, label, Icon }) => {
                    const active = isActive(pathname, href)
                    return (
                      <Link
                        key={href}
                        href={href}
                        aria-current={active ? "page" : undefined}
                        onClick={() => setMenuOpen(false)}
                        className="flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-semibold text-ink transition hover:bg-surface-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
                      >
                        <Icon className="h-5 w-5 text-ink-muted" />
                        {label}
                      </Link>
                    )
                  })}
                  <form action={logout}>
                    <button
                      type="submit"
                      className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-sm font-semibold text-danger-700 transition hover:bg-danger-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
                    >
                      Çıkış Yap
                    </button>
                  </form>
                  <button
                    type="button"
                    onClick={() => setMenuOpen(false)}
                    className="mt-1 flex min-h-11 w-full items-center justify-center rounded-xl text-sm font-semibold text-ink-muted"
                  >
                    Kapat
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </nav>
    </ThemeSurface>
  )
}
