import { evaluateConsent, readSignals } from "./consent"
import { runningPixels } from "./running-pixels"
import { getDeviceFingerprint } from "./fingerprint"
import type { AdPixels, ClarityHandle } from "./pixels"
import { guardAdNavigation, isAdSafeDocument, isAdSafeLocation, isClaritySafeLocation, isUnrecordedPath } from "./sensitive"
import { listName, startObservers } from "./observers"
import { getVisitorId, randomHex, touchSession } from "./storage"
import { type Attribution, flush, holdFlush, queueEvent, startTransport } from "./transport"
import type { TrackEvent, TrackingConfig } from "./types"
import { attachSink } from "./track"
import { hasVendorCalls } from "./vendor-events"
import { eventKeyFor, toWire } from "./wire"

// The tracking engine. Loaded (as its own chunk) only after the age gate is
// passed and the first paint is done. It owns the visitor id, the session,
// the event batches, the device fingerprint and the pixels.

let started = false

function readAttribution(): Attribution | null {
  const params = new URLSearchParams(location.search)
  const attr: Attribution = {}
  for (const key of ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"] as const) {
    const v = params.get(key)
    if (v) attr[key] = v.slice(0, 200)
  }
  try {
    if (document.referrer && new URL(document.referrer).host !== location.host) {
      // The address only, without its query string or fragment.
      const r = new URL(document.referrer)
      attr.referrer = `${r.origin}${r.pathname}`
    }
  } catch {
    // no usable referrer
  }
  attr.landing = location.pathname
  return attr
}

const PENDING_KEY = "rf:ad-pending"
const PENDING_TTL_MS = 7 * 24 * 3_600_000
// Vendor events that happen on pages the pixels are never present on (checkout, order, account): kept
// and sent, with their original event key, from the shopper's next page with a clean address.
const DEFERRABLE = ["begin_checkout", "add_shipping_info", "add_payment_info", "purchase", "sign_up", "login"] as const
type Deferrable = Extract<TrackEvent, { type: (typeof DEFERRABLE)[number] }>
type Pending = { at: number; event: Deferrable; eid?: string }
const isDeferrable = (e: TrackEvent): e is Deferrable => (DEFERRABLE as readonly string[]).includes(e.type)

const readPending = (): Pending[] => {
  try {
    const list = JSON.parse(window.localStorage.getItem(PENDING_KEY) ?? "[]") as Pending[]
    return list.filter((p) => p && typeof p.at === "number" && Date.now() - p.at < PENDING_TTL_MS && p.event && isDeferrable(p.event))
  } catch {
    return []
  }
}
const writePending = (list: Pending[]) => {
  try {
    if (list.length === 0) window.localStorage.removeItem(PENDING_KEY)
    else window.localStorage.setItem(PENDING_KEY, JSON.stringify(list.slice(-5)))
  } catch {
    // private mode: the deferred event is lost, nothing else is affected
  }
}

export function startEngine(config: TrackingConfig) {
  if (started) return
  started = true

  // Ad pixels and Clarity load only when TRACKING_ENABLED=true, whatever ids are set. Every use below reads
  // `pixels`, never `config`, so an id alone cannot start a third-party script or its address guard.
  const pixels: TrackingConfig = { ...config, ...runningPixels(config) }
  const consent = evaluateConsent(config.consentMode, readSignals())
  const firstParty = config.enabled
  const adsOn = !!(pixels.ga4 || pixels.meta || pixels.tiktok) && consent.adPixels
  const adDocumentSafe = isAdSafeDocument(window)
  const clarityDocumentSafe = isAdSafeDocument(window, isClaritySafeLocation)

  // Session recording can read the document address and referrer too.
  // Ad pixels use the strict address rule; Clarity alone only avoids ?feeling= (no reload on ordinary filters).
  if (adsOn) guardAdNavigation(window)
  else if (pixels.clarity) guardAdNavigation(window, isClaritySafeLocation)

  let fingerprint: string | null = null
  let attribution: Attribution | null = null
  let sessionId = ""
  let lastPageView = { path: "", at: 0 }
  let ads: AdPixels | null = null
  let adsLoading = false
  let clarityHandle: ClarityHandle | null = null
  let clarityLoading = false
  let clarityPath = location.pathname
  let adViewPath: string | null = null

  const adSafeNow = () => isAdSafeLocation(location.pathname, location.search)
  const claritySafeNow = () => isClaritySafeLocation(location.pathname, location.search)

  // GA4, Meta and TikTok are present only on pages with a clean address. Their libraries read the page
  // address themselves and cannot be given another one, so they are never loaded on account, checkout,
  // order or search pages, and a client-side navigation INTO one reloads the page (below) to drop them.
  const flushDeferred = () => {
    if (!ads || !adSafeNow()) return
    const list = readPending()
    if (list.length === 0) return
    writePending([])
    for (const p of list) ads.event(p.event, location.pathname, p.eid ?? eventKeyFor(p.event, () => randomHex(8)))
  }
  const loadAdsOnce = () => {
    if (ads || adsLoading || !adsOn || !adDocumentSafe || !adSafeNow()) return
    adsLoading = true
    void import("./pixels").then((m) => {
      // A route can change while this chunk is loading.
      if (!adSafeNow()) {
        adsLoading = false
        return
      }
      ads = m.loadAds(pixels)
      if (adViewPath && adSafeNow()) ads.pageView(adViewPath)
      adViewPath = null
      flushDeferred()
    })
  }
  const adEvent = (event: TrackEvent, eid: string) => {
    if (!adsOn || event.type === "page_view" || !hasVendorCalls(event)) return
    if (ads && adSafeNow()) {
      ads.event(event, location.pathname, eid)
    } else if (isDeferrable(event)) {
      // Reported from the next page with a clean address (the shopper's next page after checkout).
      writePending([...readPending(), { at: Date.now(), event, eid }])
    }
  }
  const adPageView = (path: string) => {
    if (!adsOn || !adSafeNow()) return
    if (ads) {
      ads.pageView(path)
      flushDeferred()
    } else {
      adViewPath = path
      loadAdsOnce()
    }
  }

  const clarityRoute = (path: string) => {
    if (!pixels.clarity) return
    clarityPath = path
    if (!clarityDocumentSafe || !claritySafeNow()) return
    if (clarityHandle) return clarityHandle.apply(path)
    if (clarityLoading || isUnrecordedPath(path)) return
    clarityLoading = true
    void import("./pixels").then((m) => {
      if (!clarityDocumentSafe || !claritySafeNow() || isUnrecordedPath(clarityPath)) {
        clarityLoading = false
        return
      }
      clarityHandle = m.loadClarity(pixels.clarity as string)
      clarityHandle.apply(clarityPath)
    })
  }

  if (firstParty) {
    const visitorId = getVisitorId()
    startTransport(() => ({ vid: visitorId, sid: sessionId, fp: fingerprint, attr: attribution }))
  }

  let lastProduct: string | null = null
  let cartCount: number | undefined

  const handle = (event: TrackEvent) => {
    if (event.type === "page_view") {
      // Drop every third-party library before recording an unsafe document.
      if (((ads || adsLoading) && !adSafeNow()) || ((clarityHandle || clarityLoading) && !claritySafeNow())) {
        window.location.reload()
        return
      }
      // StrictMode and quick re-renders: the same path twice within a second is one view.
      const now = Date.now()
      if (event.path === lastPageView.path && now - lastPageView.at < 1000) return
      lastPageView = { path: event.path, at: now }
    }
    if (event.type === "view_cart") cartCount = event.items.reduce((s, i) => s + Math.max(1, i.quantity ?? 1), 0)
    // ONE key per event, shared by the first-party row and every vendor call (de-duplication).
    const eid = eventKeyFor(event, () => randomHex(8))
    if (firstParty) {
      const { id, isNew } = touchSession()
      sessionId = id
      if (isNew) attribution = readAttribution()
      for (const row of toWire(event, location.pathname, eid, event.type === "page_view" && isNew)) queueEvent(row)
    }
    if (event.type === "page_view") {
      clarityRoute(event.path)
      adPageView(event.path)
    } else {
      adEvent(event, eid)
    }
    // A finished order is sent at once: the shopper may close the tab.
    if (event.type === "purchase" && firstParty) flush(true)

    // Derived events (no extra code on the catalog routes).
    if (event.type === "page_view") {
      const list = listName(location.pathname)
      if (list) handle({ type: "view_item_list", list })
      if (list === "deals") handle({ type: "view_promotion", promo: "deals" })
    }
    if (event.type === "product_view") {
      lastProduct = event.item.productId
      // A product opened in the sheet over a list (the URL carries ?product=).
      if (new URLSearchParams(location.search).has("product")) {
        handle({ type: "product_sheet_open", productId: event.item.productId })
        handle({ type: "select_item", list: listName(location.pathname) ?? "other", item: event.item, currency: event.currency })
      }
    }
  }
  attachSink(handle)
  try {
    startObservers(window, { emit: handle, lastProduct: () => lastProduct, cartCount: () => cartCount })
  } catch {
    // Derived events are a bonus: the engine runs without them.
  }

  // The device fingerprint and the pixels wait for an idle moment after the first event.
  const idle = (fn: () => void) => {
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }
    if (w.requestIdleCallback) w.requestIdleCallback(fn, { timeout: 3000 })
    else window.setTimeout(fn, 1500)
  }

  if (firstParty && config.fingerprint && consent.fingerprint) {
    // The first batch waits (at most 4 s) so it can carry the fingerprint.
    const done = new Promise<void>((resolve) => {
      window.setTimeout(resolve, 4000)
      idle(() => {
        void getDeviceFingerprint().then((id) => {
          fingerprint = id
          resolve()
        })
      })
    })
    holdFlush(done)
  }
  // Pixels that are only waiting for an idle moment (the first page view already asked for them).
  if (adsOn) idle(loadAdsOnce)
}
