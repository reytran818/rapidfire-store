import { isSensitivePath, isUnrecordedPath, safeLocation } from "./sensitive"
import type { TrackEvent, TrackingConfig } from "./types"
import { type VendorCall, vendorCalls } from "./vendor-events"

// GA4, Meta Pixel, TikTok Pixel and Microsoft Clarity. This chunk is loaded
// only when at least one id is set, only after the age gate, and after first
// paint, so none of it sits in the initial bundle. Each pixel loads only when
// ITS id is set. Events carry catalogue ids, titles, prices and totals; they
// never carry an email, name, address, phone, payment detail or search text.

// The vendors' globals (gtag, fbq, ttq, clarity) are untyped stubs they replace when their script loads.
type Loose = any // eslint-disable-line @typescript-eslint/no-explicit-any
const w = window as unknown as Record<string, Loose>

export type Pixels = {
  pageView: (path: string) => void
  event: (event: TrackEvent) => void
  route: (path: string) => void
}

function script(src: string) {
  const s = document.createElement("script")
  s.async = true
  s.src = src
  document.head.appendChild(s)
}

// --- GA4 -----------------------------------------------------------------

function ga4(id: string) {
  w.dataLayer = w.dataLayer || []
  w.gtag = function gtag() {
    // gtag.js reads the `arguments` object itself, not an array.
    // eslint-disable-next-line prefer-rest-params
    w.dataLayer.push(arguments)
  }
  w.gtag("js", new Date())
  // No automatic page_view: it would send the raw address (tokens in account links). We send our own.
  w.gtag("config", id, { send_page_view: false })
  script(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`)
  return {
    setLocation(path: string) {
      w.gtag("set", { page_location: safeLocation(location.origin, path, location.search), page_title: isSensitivePath(path) ? "Rapid Fire" : document.title })
    },
    pageView(path: string) {
      w.gtag("event", "page_view", { page_location: safeLocation(location.origin, path, location.search), page_path: isSensitivePath(path) ? "/private" : path })
    },
    send(calls: VendorCall[]) {
      for (const c of calls) w.gtag("event", c.name, c.params)
    },
  }
}

// --- Meta Pixel ----------------------------------------------------------

function meta(id: string) {
  if (!w.fbq) {
    const n: Loose = (w.fbq = function (...args: unknown[]) {
      if (n.callMethod) n.callMethod(...args)
      else n.queue.push(args)
    })
    if (!w._fbq) w._fbq = n
    n.push = n
    n.loaded = true
    n.version = "2.0"
    n.queue = []
    script("https://connect.facebook.net/en_US/fbevents.js")
  }
  // Automatic configuration (button-click events, form and email matching) stays off:
  // only the events below are sent.
  w.fbq("set", "autoConfig", false, id)
  // fbevents.js otherwise sends a PageView on every history change (the browser address, query string
  // and all). Page views are sent only by us, on pages whose address is clean.
  w.fbq.disablePushState = true
  w.fbq("init", id)
  return {
    pageView() {
      w.fbq("track", "PageView")
    },
    send(calls: VendorCall[]) {
      // eventID matches the first-party event key, so a later Conversions API feed de-duplicates.
      for (const c of calls) w.fbq("track", c.name, c.params, { eventID: c.eventId })
    },
  }
}

// --- TikTok Pixel --------------------------------------------------------

const TT_METHODS = [
  "page", "track", "identify", "instances", "debug", "on", "off", "once", "ready", "alias", "group",
  "enableCookie", "disableCookie", "holdConsent", "revokeConsent", "grantConsent",
]

function tiktok(id: string) {
  const ttq: Loose = (w.ttq = w.ttq || [])
  w.TiktokAnalyticsObject = "ttq"
  if (!ttq.load) {
    ttq.methods = TT_METHODS
    ttq.setAndDefer = (target: Loose, method: string) => {
      target[method] = (...args: unknown[]) => target.push([method, ...args])
    }
    TT_METHODS.forEach((m) => ttq.setAndDefer(ttq, m))
    ttq.instance = (name: string) => {
      const inst = (ttq._i && ttq._i[name]) || []
      TT_METHODS.forEach((m) => ttq.setAndDefer(inst, m))
      return inst
    }
    ttq.load = (sdkId: string, options?: unknown) => {
      const src = "https://analytics.tiktok.com/i18n/pixel/events.js"
      ttq._i = ttq._i || {}
      ttq._i[sdkId] = []
      ttq._i[sdkId]._u = src
      ttq._t = ttq._t || +new Date()
      ttq._o = ttq._o || {}
      ttq._o[sdkId] = options || {}
      script(`${src}?sdkid=${encodeURIComponent(sdkId)}&lib=ttq`)
    }
  }
  ttq.load(id)
  return {
    pageView() {
      w.ttq.page()
    },
    send(calls: VendorCall[]) {
      for (const c of calls) w.ttq.track(c.name, c.params, { event_id: c.eventId })
    },
  }
}

// --- Microsoft Clarity ---------------------------------------------------

const MASK = "data-clarity-mask"

function maskInputs(root: ParentNode) {
  root.querySelectorAll("input, textarea, select").forEach((el) => {
    if (el.getAttribute(MASK) !== "True") el.setAttribute(MASK, "True")
  })
}

function clarity(id: string) {
  let loaded = false
  let stopped = false
  let observer: MutationObserver | null = null

  const load = () => {
    if (loaded) return
    loaded = true
    w.clarity =
      w.clarity ||
      function (...args: unknown[]) {
        ;(w.clarity.q = w.clarity.q || []).push(args)
      }
    script(`https://www.clarity.ms/tag/${encodeURIComponent(id)}`)
  }

  // Every input, textarea and select is masked before Clarity can read it, now and as the page changes.
  maskInputs(document)
  let scheduled = false
  observer = new MutationObserver(() => {
    if (scheduled) return
    scheduled = true
    requestAnimationFrame(() => {
      scheduled = false
      maskInputs(document)
    })
  })
  observer.observe(document.body, { childList: true, subtree: true })

  const apply = (path: string) => {
    if (isUnrecordedPath(path)) {
      // Account, checkout, order and payment pages: stop recording and mask the whole page as a second guard.
      document.body.setAttribute(MASK, "True")
      if (loaded && !stopped) {
        w.clarity("stop")
        stopped = true
      }
      return
    }
    document.body.removeAttribute(MASK)
    if (!loaded) load()
    else if (stopped) {
      w.clarity("start")
      stopped = false
    }
  }
  return { apply }
}

// --- public --------------------------------------------------------------

export type AdPixels = {
  pageView: (path: string) => void
  /** `eid` is the first-party event key: every vendor call carries it as its event id. */
  event: (event: TrackEvent, path: string, eid: string) => void
}

/**
 * GA4, Meta and TikTok. The engine loads this only on a page whose address is
 * clean (see isAdSafeLocation) and calls it only while the address stays clean;
 * none of the three is ever present on account, checkout, order or search pages.
 */
export function loadAds(config: TrackingConfig): AdPixels {
  const g = config.ga4 ? ga4(config.ga4) : null
  const m = config.meta ? meta(config.meta) : null
  const t = config.tiktok ? tiktok(config.tiktok) : null
  return {
    pageView(path) {
      g?.setLocation(path)
      g?.pageView(path)
      m?.pageView()
      t?.pageView()
    },
    event(event, path, eid) {
      if (event.type === "page_view") return
      const calls = vendorCalls(event, eid)
      g?.setLocation(path)
      g?.send(calls.ga4)
      m?.send(calls.meta)
      t?.send(calls.tiktok)
    },
  }
}

export type ClarityHandle = { apply: (path: string) => void }

export const loadClarity = (id: string): ClarityHandle => clarity(id)
