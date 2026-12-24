import type { TrackEvent } from "./types"

// Events the engine derives from the page itself, so the catalog routes carry no extra code for them:
// URL changes (filters, sort, the product sheet and the cart sheet are URL state), clicks on known
// controls (tab bar, size chips, share, contact links, deal cards) and scroll depth on the home page.
// The derivations are pure and unit tested; startObservers only wires them to the DOM.

/** Catalogue facets carried in the listing URL (lib/util/catalog-filters.ts). */
export const FACET_KEYS = ["strain", "category", "tier", "format", "brand", "potency", "feeling", "min", "max", "stock"] as const
const TABS = ["shop", "search", "sale", "bag", "account"]

/** What changed between two listing queries: facets switched on or off, a new sort, the cart sheet opened. */
export function diffQuery(prev: string, next: string, cartCount?: number): TrackEvent[] {
  const a = new URLSearchParams(prev)
  const b = new URLSearchParams(next)
  const out: TrackEvent[] = []
  for (const facet of FACET_KEYS) {
    const before = new Set((a.get(facet) ?? "").split(",").filter(Boolean))
    const after = new Set((b.get(facet) ?? "").split(",").filter(Boolean))
    if (Array.from(after).some((v) => !before.has(v))) out.push({ type: "filter_used", facet, on: true })
    else if (Array.from(before).some((v) => !after.has(v))) out.push({ type: "filter_used", facet, on: false })
  }
  const sort = b.get("sort")
  if (sort !== a.get("sort")) out.push({ type: "sort_used", sort: sort && /^[a-z0-9_-]{1,30}$/i.test(sort) ? sort : "newest" })
  if (b.get("bag") === "1" && a.get("bag") !== "1") out.push({ type: "cart_open", ...(cartCount !== undefined ? { count: cartCount } : {}) })
  return out
}

/** The list a page shows, as a short machine word, or null for a page that is not a product list. */
export function listName(pathname: string): string | null {
  const parts = pathname.split("/").filter(Boolean)
  const rest = parts.length > 0 && /^[a-z]{2}$/.test(parts[0]) ? parts.slice(1) : parts
  if (rest.length === 0) return "home"
  if (rest[0] === "store" && rest.length === 1) return "store"
  if (rest[0] === "deals" && rest.length === 1) return "deals"
  if ((rest[0] === "categories" || rest[0] === "brands") && rest.length >= 2) return rest[0] === "categories" ? "category" : "brand"
  if (rest[0] === "search") return "search"
  return null
}

/** The contact channel of a link, or null (only the channels the store publishes). */
export function contactChannel(href: string | null): Extract<TrackEvent, { type: "contact" }>["channel"] | null {
  if (!href) return null
  const h = href.trim().toLowerCase()
  if (h.startsWith("tel:")) return "phone"
  if (h.startsWith("sms:")) return "sms"
  if (h.startsWith("mailto:")) return "email"
  try {
    const host = new URL(h).hostname.replace(/^www\./, "")
    if (host === "t.me" || host === "telegram.me") return "telegram"
    if (host === "wa.me" || host === "api.whatsapp.com") return "whatsapp"
    if (host === "signal.me" || host === "signal.group") return "signal"
  } catch {
    return null
  }
  return null
}

/** Thresholds newly passed at a scroll position. */
export function scrollMarks(scrolled: number, height: number, passed: Set<number>): (25 | 50 | 75 | 100)[] {
  if (height <= 0) return []
  const pct = Math.min(100, (scrolled / height) * 100)
  return ([25, 50, 75, 100] as const).filter((m) => pct >= m - 0.5 && !passed.has(m))
}

export type ObserverContext = { emit: (e: TrackEvent) => void; lastProduct: () => string | null; cartCount: () => number | undefined }

/** Wires the derivations to the page. Safe to call once. Every handler is wrapped: tracking never breaks the page. */
export function startObservers(win: Window, ctx: ObserverContext) {
  const safe = (fn: () => void) => {
    try {
      fn()
    } catch {
      // tracking never breaks the page
    }
  }
  let lastQuery = win.location.search
  let lastPath = win.location.pathname
  const onUrl = () =>
    safe(() => {
      const { pathname, search } = win.location
      if (pathname === lastPath && search !== lastQuery) for (const e of diffQuery(lastQuery, search, ctx.cartCount())) ctx.emit(e)
      lastQuery = search
      lastPath = pathname
    })
  for (const method of ["pushState", "replaceState"] as const) {
    const original = win.history[method].bind(win.history)
    win.history[method] = (data, unused, url) => {
      original(data, unused, url)
      onUrl()
    }
  }
  win.addEventListener("popstate", onUrl)

  win.document.addEventListener(
    "click",
    (event) =>
      safe(() => {
        const target = event.target instanceof Element ? event.target : null
        if (!target) return
        const tab = target.closest('[data-testid="tab-bar"] li')
        if (tab?.parentElement) {
          const index = Array.from(tab.parentElement.children).indexOf(tab)
          if (TABS[index]) ctx.emit({ type: "tab_bar", tab: TABS[index] })
        }
        if (target.closest('[data-testid="option-button"]')) ctx.emit({ type: "size_pick", productId: ctx.lastProduct() })
        if (target.closest(".rf-product-share")) ctx.emit({ type: "share" })
        const link = target.closest("a[href]")
        const channel = contactChannel(link?.getAttribute("href") ?? null)
        if (channel) ctx.emit({ type: "contact", channel })
        const deal = link?.getAttribute("href")?.match(/\/deals\/([a-z0-9-]{1,60})(?:[/?#]|$)/)
        if (deal) ctx.emit({ type: "select_promotion", promo: deal[1] })
      }),
    { capture: true, passive: true }
  )

  const passed = new Set<number>()
  let scrollPath = win.location.pathname
  let ticking = false
  win.addEventListener(
    "scroll",
    () => {
      if (ticking) return
      ticking = true
      win.requestAnimationFrame(() =>
        safe(() => {
          ticking = false
          if (listName(win.location.pathname) !== "home") return
          if (win.location.pathname !== scrollPath) {
            scrollPath = win.location.pathname
            passed.clear()
          }
          const doc = win.document.documentElement
          for (const pct of scrollMarks(win.scrollY + win.innerHeight, doc.scrollHeight, passed)) {
            passed.add(pct)
            ctx.emit({ type: "scroll_depth", pct })
          }
        })
      )
    },
    { passive: true }
  )
  return { resetScroll: () => passed.clear() }
}
