// Pages that must not feed the ad pixels or session recording. Account pages
// can carry a reset or verification token in the address, checkout holds the
// address and payment forms, an order page names an order, and the search page
// carries what the shopper typed in its address. The unsubscribe, confirm-email and cart-recovery links carry a
// signed token in the address.

const SENSITIVE = /^\/[a-z]{2}\/(account|verify-account|checkout|order|octopay|search|unsubscribe|email|cart\/recover)(\/|$)/
const NOT_RECORDED = /^\/[a-z]{2}\/(account|verify-account|checkout|order|octopay|cart|search|unsubscribe|email)(\/|$)/

// Query keys that carry no personal data: campaign tags and catalogue view state.
// Anything else (?q=, ?ref=, ?token=, ?email=, ...) keeps the ad pixels quiet on that page.
const AD_SAFE_QUERY = /^(utm_[a-z]+|gclid|fbclid|ttclid|product|bag|menu|filters|v_id|strain|sort|page)$/

/**
 * Session recording only needs to stay away from the feeling view state (?feeling=): ordinary
 * catalogue filters (category, price, stock ...) stay recordable and never force a reload.
 * Masked and private paths are handled separately by isUnrecordedPath.
 */
export function isClaritySafeLocation(_path: string, search: string): boolean {
  return !new URLSearchParams(search).has("feeling")
}

export type LocationRule = (path: string, search: string) => boolean

/** True when the CURRENT address may be seen by the ad pixels: not a sensitive path and only safe query keys. */
export function isAdSafeLocation(path: string, search: string): boolean {
  if (SENSITIVE.test(path)) return false
  for (const key of Array.from(new URLSearchParams(search).keys())) {
    if (!AD_SAFE_QUERY.test(key)) return false
  }
  return true
}

/** No ad-pixel page view is sent for these paths, and the ad pixel scripts are not present on them. */
export const isSensitivePath = (path: string) => SENSITIVE.test(path)

/** Session recording (Clarity) is stopped on these paths. */
export const isUnrecordedPath = (path: string) => NOT_RECORDED.test(path)

/** The address a pixel is told about: no query string except campaign tags, and nothing for a sensitive page. */
export function safeLocation(origin: string, path: string, search: string): string {
  if (isSensitivePath(path)) return `${origin}/${path.split("/")[1] ?? "us"}/private`
  const keep = new URLSearchParams()
  const params = new URLSearchParams(search)
  for (const key of ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid"]) {
    const v = params.get(key)
    if (v) keep.set(key, v.slice(0, 100))
  }
  const q = keep.toString()
  return `${origin}${path}${q ? `?${q}` : ""}`
}

/** Drop the document before an unsafe URL can become visible to loaded ad libraries. */
export function guardAdNavigation(win: Window, safe: LocationRule = isAdSafeLocation): void {
  const needsDocument = (href: string | URL) => {
    const next = new URL(href, win.location.href)
    return next.origin === new URL(win.location.href).origin &&
      safe(win.location.pathname, win.location.search) !== safe(next.pathname, next.search)
  }

  // Cross the boundary in both directions so a clean document cannot later go Back
  // to an unsafe same-document history entry after loading ads.
  // Next navigation and filter/overlay controls both use the History API. Guard before
  // the original method runs, rather than reloading after the address is exposed.
  for (const method of ["pushState", "replaceState"] as const) {
    const original = win.history[method].bind(win.history)
    win.history[method] = (data, unused, url) => {
      if (url != null && needsDocument(url)) {
        const target = new URL(url, win.location.href).href
        if (method === "replaceState") win.location.replace(target)
        else win.location.assign(target)
        return
      }
      original(data, unused, url)
    }
  }

  // Capture links before Next can turn them into client navigation.
  win.addEventListener("click", (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null
    if (!link || (link.target && link.target !== "_self") || link.hasAttribute("download") || !needsDocument(link.href)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    win.location.assign(link.href)
  }, true)
}

/** Unsafe initial URLs and same-origin referrers must remain invisible to ad libraries. */
export function isAdSafeDocument(win: Window, safe: LocationRule = isAdSafeLocation): boolean {
  try {
    const navigation = win.performance.getEntriesByType("navigation")[0]
    if (!navigation) return false
    const initial = new URL(navigation.name)
    if (initial.origin !== new URL(win.location.href).origin || !safe(initial.pathname, initial.search)) return false
    const referrer = win.document?.referrer
    if (referrer) {
      const previous = new URL(referrer)
      if (previous.origin === initial.origin && !safe(previous.pathname, previous.search)) return false
    }
    return true
  } catch {
    return false
  }
}
