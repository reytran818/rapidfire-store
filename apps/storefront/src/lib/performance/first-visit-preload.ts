/**
 * First-visit preload: once per browser session, after the first page has loaded and gone idle, quietly warm what the
 * next tap needs so it opens at once: the route payloads (RSC, plus the page code it names) of the first catalog
 * categories this page links to. Product sheets are not warmed here: every product card warms its own sheet on touch,
 * hover and focus.
 *
 * What it never touches: the bag, checkout, account, orders, payment returns, search, the API, other pages than category
 * pages, filtered addresses (anything with a query), and other sites. A warmed page keeps Next's router-cache freshness
 * rules, and the cart and checkout always read live. One request in flight at a time: each route waits for its own
 * response (seen by the preload's own resource observer) or a timeout before the next starts, so the byte cap and the
 * error stop see every answer before anything more is sent. Bounded by request and byte caps (a started route reserves
 * its bytes), one route per idle slot, paused while the tab is hidden or the shopper touches or scrolls, nothing more
 * after the first tap (click) or key press, stopped by a navigation, two errors or slow answers, or `cancel()`. Nothing
 * on Save-Data, 2g or for crawlers; one category on 3g.
 */

export type PreloadMode = "none" | "lite" | "full"

export const PRELOAD_SESSION_KEY = "rf-first-visit-preload"

/**
 * Caps per mode. `requests`: route prefetches started by this module, one per planned category (Next's own viewport
 * prefetches are not counted against it, but their bytes are). `bytes`: transferred bytes of every RSC and same-origin
 * page code (`/_next/static/` JS and CSS) response that finishes after the preload started, plus `ROUTE_RESERVE_BYTES`
 * for every route started whose own answer was not seen (kept for good, also when the wait times out with no answer:
 * the request may still arrive). Code the shopper's own actions load in that time counts too (conservative). Photos
 * never count. Measured on the lane build (2026-12-11): a catalog route payload is 50 to 80 KB gzip (it carries 48
 * product cards). The full plan is the first two categories the page links to (page order: on home, the first row of
 * "Find your format", which Next does not prefetch): at most about 160 KB; 200 KB stops a runaway. On 3g: one category.
 */
export const PRELOAD_LIMITS = {
  full: { requests: 2, bytes: 200_000 },
  lite: { requests: 1, bytes: 150_000 },
} as const

/** Wait after the shopper touches, scrolls or types before the next route, and between routes. */
const INTERACTION_QUIET_MS = 1000
const TASK_GAP_MS = 300
const ERROR_BURST = 2
/**
 * A route prefetch is finished when its RSC response is observed. After this long without it, it counts as an error only
 * if some route answer was seen meanwhile; when none was, Next most likely had the route already and sent nothing (no
 * error, but its reservation is kept, because the request may still be on its way).
 */
export const ROUTE_TIMEOUT_MS = 10_000
/** Reserved against the byte cap from a route's start until its response is seen (the largest measured route payload). */
export const ROUTE_RESERVE_BYTES = 80_000
/** Where a browser does not report a response's status (Safari, Firefox), an answer this slow counts as an error. */
export const SLOW_RESPONSE_MS = 5_000

// "bot" as its own word, a "...bot/" product token, or "...bot;" / "...bot)" after a name of 3+ letters ("SemrushBot;"),
// but not a phone brand ending in "bot" ("Cubot").
const BOT_UA = /(^|[^a-z])bot\b|bot\/|[a-z]{3,}bot[;)]|crawl|spider|slurp|facebookexternalhit|embedly|preview|headless|lighthouse-ci|pingdom/i

type ConnectionInfo = { saveData?: boolean; effectiveType?: string }

export function preloadMode(env: { userAgent: string; connection?: ConnectionInfo }): PreloadMode {
  if (BOT_UA.test(env.userAgent)) return "none"
  const connection = env.connection
  if (connection?.saveData) return "none"
  const type = connection?.effectiveType ?? ""
  if (/(^|-)2g$/.test(type)) return "none"
  if (type === "3g") return "lite"
  return "full"
}

/** True the first time in a browser session; false afterwards or when session storage cannot be used. */
export function claimSession(storage: Storage | undefined): boolean {
  try {
    if (!storage || storage.getItem(PRELOAD_SESSION_KEY)) return false
    storage.setItem(PRELOAD_SESSION_KEY, "1")
    return true
  } catch {
    return false
  }
}

const SEGMENT = "[a-z0-9-]+"

/** The first categories (page order) this page links to, the page the shopper is on left out. */
export function planPreload(
  doc: ParentNode,
  options: { countryCode: string; currentPath: string; mode: Exclude<PreloadMode, "none">; origin?: string }
): string[] {
  const origin = options.origin ?? (typeof location !== "undefined" ? location.origin : "http://localhost")
  const cc = options.countryCode.toLowerCase()
  if (!/^[a-z]{2}$/.test(cc)) return []
  const category = new RegExp(`^/${cc}/categories/${SEGMENT}(/${SEGMENT})*$`)
  const routes: string[] = []
  for (const a of Array.from(doc.querySelectorAll("a[href]"))) {
    if (routes.length >= PRELOAD_LIMITS[options.mode].requests) break
    if (a.closest("[data-testid=product-wrapper]")) continue
    let url: URL
    try {
      url = new URL(a.getAttribute("href") ?? "", origin)
    } catch {
      continue
    }
    if (url.origin !== origin || url.search || url.hash) continue
    const path = url.pathname.replace(/\/$/, "") || "/"
    if (path !== options.currentPath && !routes.includes(path) && category.test(path)) routes.push(path)
  }
  return routes
}

export type ResourceEntry = { name: string; duration: number; transferSize: number; responseStatus?: number }

export type PreloadDeps = {
  plan: () => string[]
  prefetchRoute: (href: string) => void
  requestIdle: (fn: () => void) => number
  cancelIdle: (id: number) => void
  setTimer: (fn: () => void, ms: number) => number
  clearTimer: (id: number) => void
  now: () => number
  isHidden: () => boolean
  path: () => string
  listen: (event: string, fn: () => void) => () => void
  /** Every resource response that finishes from now on (the preload's own observer, not the 250-entry global buffer). */
  observe: (fn: (entry: ResourceEntry) => void) => () => void
  /** Responses the page already had before the preload started (best effort; used only to skip prefetched routes). */
  earlier: () => ReadonlyArray<{ name: string }>
}

const urlOf = (name: string): URL | null => {
  try {
    return new URL(name, "http://localhost")
  } catch {
    return null
  }
}

/** The page path of an RSC (route payload) response, else null. */
const routePathOf = (name: string): string | null => {
  const url = urlOf(name)
  if (!url || !url.searchParams.has("_rsc")) return null
  return url.pathname.replace(/\/$/, "") || "/"
}

const countsAgainstCap = (name: string): boolean => {
  const url = urlOf(name)
  if (!url) return false
  if (url.searchParams.has("_rsc")) return true
  return url.pathname.startsWith("/_next/static/") && /\.(js|css)$/.test(url.pathname)
}

const failed = (entry: ResourceEntry): boolean =>
  entry.responseStatus ? entry.responseStatus >= 500 : entry.duration >= SLOW_RESPONSE_MS

/** Starts the preload and returns `cancel`. Call once, after the first page has loaded and painted. */
export function startFirstVisitPreload(deps: PreloadDeps, mode: PreloadMode): () => void {
  if (mode === "none") return () => {}
  const limits = PRELOAD_LIMITS[mode]
  const startPath = deps.path()
  let tasks: string[] | null = null
  let started = 0
  let stopped = false
  let busy = false
  let routesClosed = false
  let lastInteraction = -Infinity
  let idle: number | undefined
  let timer: number | undefined
  let wait: number | undefined
  let bytes = 0
  let reserved = 0
  let errors = 0
  const fetched = new Set<string>()
  let waitingFor: { path: string; settle: (entry: ResourceEntry) => void } | null = null
  // Whether any route answer (ours or Next's own) arrived during the current route wait.
  let routeAnswerSeen = false

  const onEntry = (entry: ResourceEntry) => {
    if (countsAgainstCap(entry.name)) bytes += entry.transferSize || 0
    const path = routePathOf(entry.name)
    if (!path) return
    fetched.add(path)
    routeAnswerSeen = true
    if (waitingFor?.path === path) waitingFor.settle(entry)
  }
  const touched = () => { lastInteraction = deps.now() }
  // A tap (click) or key press means the shopper is choosing: from then on no new page payload is decoded under their
  // input. A finger landing (pointerdown) only pauses: on a phone it is usually the start of a scroll (pointercancel).
  const committed = () => { touched(); routesClosed = true }
  const unlisten = [
    deps.observe(onEntry),
    ...["click", "keydown"].map((event) => deps.listen(event, committed)),
    ...["pointerdown", "touchstart", "wheel", "scroll"].map((event) => deps.listen(event, touched)),
    deps.listen("visibilitychange", () => { if (!deps.isHidden()) schedule() }),
  ]

  const stop = () => {
    if (stopped) return
    stopped = true
    if (idle !== undefined) deps.cancelIdle(idle)
    for (const id of [timer, wait]) if (id !== undefined) deps.clearTimer(id)
    idle = timer = wait = undefined
    waitingFor = null
    unlisten.forEach((off) => off())
  }

  function schedule() {
    if (stopped || busy || idle !== undefined || timer !== undefined || deps.isHidden()) return
    idle = deps.requestIdle(step)
  }

  function step() {
    idle = undefined
    if (stopped) return
    if (deps.path() !== startPath) return stop()
    if (deps.isHidden()) return
    const quietFor = deps.now() - lastInteraction
    if (quietFor < INTERACTION_QUIET_MS) {
      timer = deps.setTimer(() => { timer = undefined; schedule() }, INTERACTION_QUIET_MS - quietFor)
      return
    }
    if (!tasks) {
      for (const entry of deps.earlier()) {
        const path = routePathOf(entry.name)
        if (path) fetched.add(path)
      }
      tasks = deps.plan()
    }
    while (tasks.length && fetched.has(tasks[0])) tasks.shift()
    const route = tasks.shift()
    if (!route || routesClosed || started >= limits.requests || bytes + reserved + ROUTE_RESERVE_BYTES > limits.bytes) return stop()
    started++
    busy = true
    reserved += ROUTE_RESERVE_BYTES
    let settled = false
    const settle = (error: boolean, keepReserve: boolean) => {
      if (settled) return
      settled = true
      if (wait !== undefined) deps.clearTimer(wait)
      wait = undefined
      waitingFor = null
      if (!keepReserve) reserved -= ROUTE_RESERVE_BYTES
      busy = false
      if (error) errors++
      if (stopped) return
      if (errors >= ERROR_BURST) return stop()
      timer = deps.setTimer(() => { timer = undefined; schedule() }, TASK_GAP_MS)
    }
    routeAnswerSeen = false
    wait = deps.setTimer(() => {
      wait = undefined
      // No route answer of any kind in the whole wait: most likely nothing was sent (Next had it), so no error; the
      // reservation is kept all the same, in case the request is only slow.
      settle(routeAnswerSeen, true)
    }, ROUTE_TIMEOUT_MS)
    waitingFor = { path: route, settle: (entry) => settle(failed(entry), false) }
    try {
      deps.prefetchRoute(route)
    } catch {
      settle(true, false)
    }
  }

  schedule()
  return stop
}

/**
 * Browser wiring: the router's prefetch, idle callbacks and a resource observer of its own.
 * `landingPath` is the page the shopper first loaded; when they have already moved on, nothing runs this session.
 */
export function runFirstVisitPreload(router: { prefetch: (href: string) => void }, countryCode: string, landingPath?: string): () => void {
  const nav = navigator as Navigator & { connection?: ConnectionInfo }
  const mode = preloadMode({ userAgent: nav.userAgent, connection: nav.connection })
  if (mode === "none" || !claimSession(window.sessionStorage)) return () => {}
  if (landingPath !== undefined && location.pathname !== landingPath) return () => {}
  const resources = () => (typeof performance.getEntriesByType === "function" ? performance.getEntriesByType("resource") : [])
  const idle = typeof window.requestIdleCallback === "function"
  return startFirstVisitPreload(
    {
      plan: () =>
        planPreload(document, {
          countryCode,
          currentPath: location.pathname.replace(/\/$/, "") || "/",
          mode,
        }),
      prefetchRoute: (href) => router.prefetch(href),
      requestIdle: (fn) => (idle ? window.requestIdleCallback(fn, { timeout: 4000 }) : window.setTimeout(fn, 1000)),
      cancelIdle: (id) => (idle ? window.cancelIdleCallback(id) : window.clearTimeout(id)),
      setTimer: (fn, ms) => window.setTimeout(fn, ms),
      clearTimer: (id) => window.clearTimeout(id),
      now: () => performance.now(),
      isHidden: () => document.visibilityState === "hidden",
      path: () => location.pathname,
      listen: (event, fn) => {
        const target = event === "visibilitychange" ? document : window
        target.addEventListener(event, fn, { passive: true, capture: true })
        return () => target.removeEventListener(event, fn, { capture: true })
      },
      observe: (fn) => {
        // No observer (very old browsers): nothing is seen, so each route waits out its timeout with no error counted and
        // keeps its reservation; the request cap (two routes, one on 3g) is what ends the preload.
        if (typeof PerformanceObserver !== "function") return () => {}
        const observer = new PerformanceObserver((list) => list.getEntries().forEach((entry) => fn(entry as unknown as ResourceEntry)))
        try {
          observer.observe({ type: "resource" })
        } catch {
          return () => {}
        }
        return () => observer.disconnect()
      },
      earlier: resources,
    },
    mode
  )
}
