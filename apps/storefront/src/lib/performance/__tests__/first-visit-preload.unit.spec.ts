/** @jest-environment jsdom */
import {
  PRELOAD_LIMITS,
  ROUTE_RESERVE_BYTES,
  ROUTE_TIMEOUT_MS,
  SLOW_RESPONSE_MS,
  PRELOAD_SESSION_KEY,
  claimSession,
  planPreload,
  preloadMode,
  runFirstVisitPreload,
  startFirstVisitPreload,
  type PreloadDeps,
} from "../first-visit-preload"

const ua = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"

describe("preloadMode", () => {
  it("runs in full on a normal connection", () => {
    expect(preloadMode({ userAgent: ua, connection: { effectiveType: "4g" } })).toBe("full")
    expect(preloadMode({ userAgent: ua })).toBe("full")
  })
  it("does nothing with Save-Data on, whatever the connection", () => {
    expect(preloadMode({ userAgent: ua, connection: { saveData: true, effectiveType: "4g" } })).toBe("none")
  })
  it("does nothing on 2g and slow-2g, less on 3g", () => {
    expect(preloadMode({ userAgent: ua, connection: { effectiveType: "2g" } })).toBe("none")
    expect(preloadMode({ userAgent: ua, connection: { effectiveType: "slow-2g" } })).toBe("none")
    expect(preloadMode({ userAgent: ua, connection: { effectiveType: "3g" } })).toBe("lite")
  })
  it("keeps the preload for phones whose brand ends in bot (Cubot)", () => {
    expect(preloadMode({ userAgent: "Mozilla/5.0 (Linux; Android 12; CUBOT P60 Build/SP1A.210812.016) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36" })).toBe("full")
    expect(preloadMode({ userAgent: "Mozilla/5.0 (Linux; Android 10; Cubot_X30) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36" })).toBe("full")
  })
  it("does nothing for crawlers and headless browsers", () => {
    for (const bot of ["Mozilla/5.0 (compatible; SemrushBot; +http://www.semrush.com/bot.html)", "Mozilla/5.0 (compatible; MJ12bot/v1.4.8)", "Mozilla/5.0 (compatible; YandexBot/3.0)"]) {
      expect(preloadMode({ userAgent: bot })).toBe("none")
    }
    for (const bot of ["Googlebot/2.1 (+http://www.google.com/bot.html)", "Mozilla/5.0 (compatible; bingbot/2.0)", "facebookexternalhit/1.1", "Mozilla/5.0 HeadlessChrome/131.0.0.0", "Mozilla/5.0 (compatible; AhrefsBot/7.0)"]) {
      expect(preloadMode({ userAgent: bot })).toBe("none")
    }
  })
})

describe("claimSession", () => {
  beforeEach(() => sessionStorage.clear())
  it("claims once per browser session", () => {
    expect(claimSession(sessionStorage)).toBe(true)
    expect(sessionStorage.getItem(PRELOAD_SESSION_KEY)).toBe("1")
    expect(claimSession(sessionStorage)).toBe(false)
  })
  it("never runs when storage is unavailable (no way to stop it repeating on every page)", () => {
    const broken = { getItem: () => { throw new Error("blocked") }, setItem: () => { throw new Error("blocked") } }
    expect(claimSession(broken as unknown as Storage)).toBe(false)
  })
})

const page = (html: string) => {
  document.body.innerHTML = html
  return document
}

describe("planPreload", () => {
  const html = `
    <header><a href="/us">Home</a><a href="/us/store">Shop</a></header>
    <main>
      <a href="/us/categories/flower">Flower</a><a href="/us/categories/vapes">Vapes</a>
      <a href="/us/brands/devour">Devour</a><a href="/us/brands/jeeter">Jeeter</a>
      <article data-testid="product-wrapper"><a data-testid="product-link" href="/us/products/one">1</a></article>
      <article data-testid="product-wrapper"><a data-testid="product-link" href="/us/products/two">2</a></article>
      <a href="/us/cart">Cart</a><a href="/us/checkout?step=address">Checkout</a><a href="/us/account">Account</a>
      <a href="/us/account/orders">Orders</a><a href="/us/order/abc/confirmed">Order</a><a href="/api/shell">api</a>
      <a href="/us/search?q=x">Search</a><a href="/us/store?strain=indica">Filtered</a><a href="https://example.com/us/store">Out</a>
      <a href="/us/octopay/return">Pay</a><a href="/us/verify-account">Verify</a>
    </main>
    <footer><a href="/us/brands">Brands</a><a href="/us/deals">Deals</a><a href="/us/categories/flower">Flower again</a>
      <a href="/us/categories/edibles">Edibles</a><a href="/us/brands/stiiizy">Stiiizy</a><a href="/us/brands/cookies">Cookies</a>
      <a href="/us/about">About</a></footer>`

  it("plans only the first two categories in page order: no product sheet, store, deals, brand or personal page", () => {
    const routes = planPreload(page(html), { countryCode: "us", currentPath: "/us", mode: "full" })
    expect(routes).toEqual(["/us/categories/flower", "/us/categories/vapes"])
    for (const route of routes) expect(route).not.toMatch(/cart|checkout|account|order|octopay|verify|api|search|deals|brands|store|products|\?/)
  })

  it("caps the full plan at two requests and about 200 KB, with no product-sheet reads", () => {
    expect(PRELOAD_LIMITS.full).toEqual({ requests: 2, bytes: 200_000 })
  })

  it("leaves out the page the shopper is on", () => {
    const routes = planPreload(page(html), { countryCode: "us", currentPath: "/us/categories/flower", mode: "full" })
    expect(routes).toEqual(["/us/categories/vapes", "/us/categories/edibles"])
  })

  it("plans a category even when its link is on screen and repeated further down", () => {
    const doc = page(`<a href="/us/categories/flower">F</a><a href="/us/categories/vapes">V</a><a href="/us/categories/flower">F again</a>`)
    expect(planPreload(doc, { countryCode: "us", currentPath: "/us", mode: "full" })).toEqual(["/us/categories/flower", "/us/categories/vapes"])
  })

  it("plans one category on a slow connection (3g), and no other page", () => {
    expect(planPreload(page(html), { countryCode: "us", currentPath: "/us", mode: "lite" })).toEqual(["/us/categories/flower"])
    expect(planPreload(page(html), { countryCode: "us", currentPath: "/us/store", mode: "lite" })).toEqual(["/us/categories/flower"])
    expect(PRELOAD_LIMITS.lite).toEqual({ requests: 1, bytes: 150_000 })
  })

  it("rejects handles and slugs that are not plain catalog names", () => {
    const routes = planPreload(page(`<a href="/us/categories/flower/../../checkout">x</a><a href="/us/categories/a%2Fb">y</a>
      <article data-testid="product-wrapper"><a href="/us/categories/inside-a-card">p</a></article>`), { countryCode: "us", currentPath: "/us", mode: "full" })
    expect(routes).toEqual([])
  })
})

type Entry = { name: string; duration: number; transferSize: number; responseStatus?: number }

type Harness = {
  deps: PreloadDeps
  prefetched: string[]
  runIdle: () => void
  idleQueue: Array<() => void>
  advance: (ms: number) => void
  now: { t: number }
  setHidden: (hidden: boolean) => void
  fire: (event: string) => void
  respond: (entry: Partial<Entry> & { name: string }) => void
  earlier: Entry[]
  setPath: (path: string) => void
  observing: () => number
}

const rsc = (path: string) => `http://localhost${path}?_rsc=abc`
const FLOWER = "/us/categories/flower"
const VAPES = "/us/categories/vapes"

/**
 * A fake browser: route prefetches never answer by themselves (a slow backend); `respond` delivers a resource entry
 * to the observer the preload owns, exactly as a finished response would.
 */
function harness(plan: string[] = [FLOWER, VAPES, "/us/categories/edibles"]): Harness {
  const prefetched: string[] = []
  const idleQueue: Array<() => void> = []
  const timers: Array<{ at: number; fn: () => void }> = []
  const now = { t: 0 }
  let hidden = false
  let path = "/us"
  const listeners = new Map<string, Set<() => void>>()
  const observers = new Set<(entry: Entry) => void>()
  const earlier: Entry[] = []
  const deps: PreloadDeps = {
    plan: () => plan,
    prefetchRoute: (href) => { prefetched.push(href) },
    requestIdle: (fn) => { idleQueue.push(fn); return idleQueue.length },
    cancelIdle: () => {},
    setTimer: (fn, ms) => { timers.push({ at: now.t + ms, fn }); return timers.length },
    clearTimer: (id) => { timers[id - 1].fn = () => {} },
    now: () => now.t,
    isHidden: () => hidden,
    path: () => path,
    listen: (event, fn) => {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event)!.add(fn)
      return () => listeners.get(event)!.delete(fn)
    },
    observe: (fn) => { observers.add(fn); return () => observers.delete(fn) },
    earlier: () => earlier,
  }
  return {
    deps, prefetched, idleQueue, now, earlier,
    runIdle: () => { const fn = idleQueue.shift(); fn?.() },
    advance: (ms) => {
      now.t += ms
      for (const timer of timers.filter((t) => t.at <= now.t)) { const fn = timer.fn; timer.fn = () => {}; fn() }
    },
    setHidden: (h) => { hidden = h; listeners.get("visibilitychange")?.forEach((fn) => fn()) },
    fire: (event) => listeners.get(event)?.forEach((fn) => fn()),
    respond: (entry) => observers.forEach((fn) => fn({ duration: 200, transferSize: 30_000, responseStatus: 200, ...entry })),
    setPath: (p) => { path = p },
    observing: () => observers.size,
  }
}

const flush = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve()
}

/** Lets time pass in 1 s steps, answering every route prefetch as soon as it is sent (a healthy backend). */
const drain = async (h: Harness, steps = 30, answer = true) => {
  let answered = 0
  for (let i = 0; i < steps; i++) {
    h.advance(1000)
    h.runIdle()
    await flush()
    if (answer) while (answered < h.prefetched.length) h.respond({ name: rsc(h.prefetched[answered++]) })
    await flush()
  }
}

describe("startFirstVisitPreload", () => {
  it("waits for an idle slot, then warms one route per idle slot, two at most", async () => {
    const h = harness()
    startFirstVisitPreload(h.deps, "full")
    expect(h.prefetched).toEqual([])
    h.runIdle()
    expect(h.prefetched).toEqual([FLOWER])
    h.runIdle()
    expect(h.prefetched).toEqual([FLOWER])
    await drain(h)
    expect(h.prefetched).toEqual([FLOWER, VAPES])
  })

  it("warms a single route on 3g", async () => {
    const h = harness()
    startFirstVisitPreload(h.deps, "lite")
    await drain(h)
    expect(h.prefetched).toEqual([FLOWER])
  })

  it("starts the next route only after the previous route's response has arrived (one request in flight)", async () => {
    const h = harness()
    startFirstVisitPreload(h.deps, "full")
    h.runIdle()
    expect(h.prefetched).toEqual([FLOWER])
    // A slow backend: nothing answers for 8 s, so nothing else may be sent.
    await drain(h, 8, false)
    expect(h.prefetched).toEqual([FLOWER])
    h.respond({ name: rsc(FLOWER) })
    await drain(h, 2, false)
    expect(h.prefetched).toEqual([FLOWER, VAPES])
  })

  it("gives up waiting after the route timeout, counts it as an error when other route answers were seen, and two such timeouts stop everything", async () => {
    const h = harness(["/us/a", "/us/b", "/us/c"])
    startFirstVisitPreload(h.deps, "full")
    h.runIdle()
    // The backend answers other route payloads (Next's own prefetches) but never this one: a real failure.
    h.respond({ name: rsc("/us/elsewhere"), transferSize: 0 })
    await drain(h, ROUTE_TIMEOUT_MS / 1000 + 2, false)
    expect(h.prefetched).toEqual(["/us/a", "/us/b"])
    h.respond({ name: rsc("/us/elsewhere-2"), transferSize: 0 })
    // The second error stops at once, without waiting for another idle slot.
    h.advance(ROUTE_TIMEOUT_MS)
    expect(h.observing()).toBe(0)
    await drain(h, 60, false)
    expect(h.prefetched).toEqual(["/us/a", "/us/b"])
  })

  it("does not count a wait in which no route answer of any kind was seen (Next already had the route) as an error", async () => {
    const h = harness()
    startFirstVisitPreload(h.deps, "full")
    h.runIdle()
    // router.prefetch sends nothing for a route in Next's cache: no response ever comes.
    await drain(h, 2 * (ROUTE_TIMEOUT_MS / 1000) + 4, false)
    expect(h.prefetched).toEqual([FLOWER, VAPES])
  })

  it("keeps the reservation of a wait that timed out with no answer, since the request may still arrive", async () => {
    const h = harness()
    startFirstVisitPreload(h.deps, "full")
    h.runIdle()
    // Page code the shopper's own action loads meanwhile (not a route answer, so the wait still sees none). After the
    // timeout: 80 KB kept + 50 KB + 80 KB for the next route passes 200 KB.
    h.respond({ name: "http://localhost/_next/static/chunks/app/page-abc.js", transferSize: 50_000 })
    await drain(h, ROUTE_TIMEOUT_MS / 1000 + 10, false)
    expect(h.prefetched).toEqual([FLOWER])
  })

  it("never starts more than the request cap", async () => {
    const routes = Array.from({ length: 40 }, (_, i) => `/us/categories/c${i}`)
    const h = harness(routes)
    startFirstVisitPreload(h.deps, "full")
    await drain(h, 80)
    expect(h.prefetched.length).toBe(PRELOAD_LIMITS.full.requests)
  })

  it("stops once the preloaded bytes reach the byte cap", async () => {
    const h = harness()
    startFirstVisitPreload(h.deps, "full")
    h.runIdle()
    h.respond({ name: rsc(FLOWER), transferSize: PRELOAD_LIMITS.full.bytes + 1 })
    await drain(h)
    expect(h.prefetched).toEqual([FLOWER])
  })

  it("reserves a route's bytes before sending it, so the cap is never passed by the next request", async () => {
    const h = harness()
    startFirstVisitPreload(h.deps, "full")
    h.runIdle()
    // Under the cap, but not by a whole route payload.
    h.respond({ name: rsc(FLOWER), transferSize: PRELOAD_LIMITS.full.bytes - ROUTE_RESERVE_BYTES + 1 })
    await drain(h)
    expect(h.prefetched).toEqual([FLOWER])
  })

  it("counts the page code a prefetch pulls in against the byte cap", async () => {
    const h = harness()
    startFirstVisitPreload(h.deps, "full")
    h.runIdle()
    h.respond({ name: "http://localhost/_next/static/chunks/app/page-abc.js", transferSize: PRELOAD_LIMITS.full.bytes })
    h.respond({ name: rsc(FLOWER), transferSize: 1_000 })
    await drain(h)
    expect(h.prefetched).toEqual([FLOWER])
  })

  it("does not count unrelated responses (photos) against the byte cap", async () => {
    const h = harness()
    startFirstVisitPreload(h.deps, "full")
    h.runIdle()
    h.respond({ name: "http://localhost/_next/image?url=x&w=640", transferSize: PRELOAD_LIMITS.full.bytes })
    h.respond({ name: rsc(FLOWER), transferSize: 1_000 })
    await drain(h)
    expect(h.prefetched).toEqual([FLOWER, VAPES])
  })

  it("stops after a burst of server errors", async () => {
    const h = harness(["/us/a", "/us/b", "/us/c"])
    startFirstVisitPreload(h.deps, "full")
    h.runIdle()
    h.respond({ name: rsc("/us/a"), responseStatus: 503 })
    await drain(h, 2, false)
    h.respond({ name: rsc("/us/b"), responseStatus: 500 })
    // The second error stops at once, without waiting for another idle slot.
    expect(h.observing()).toBe(0)
    await drain(h, 30, false)
    expect(h.prefetched).toEqual(["/us/a", "/us/b"])
  })

  it("stops on slow answers in a browser that does not report the status (Safari)", async () => {
    const h = harness(["/us/a", "/us/b", "/us/c"])
    startFirstVisitPreload(h.deps, "full")
    h.runIdle()
    h.respond({ name: rsc("/us/a"), responseStatus: undefined, duration: SLOW_RESPONSE_MS + 1 })
    await drain(h, 2, false)
    h.respond({ name: rsc("/us/b"), responseStatus: undefined, duration: SLOW_RESPONSE_MS + 1 })
    expect(h.observing()).toBe(0)
    await drain(h, 30, false)
    expect(h.prefetched).toEqual(["/us/a", "/us/b"])
  })

  it("keeps going in that browser while answers are quick", async () => {
    const h = harness(["/us/a", "/us/b"])
    startFirstVisitPreload(h.deps, "full")
    h.runIdle()
    h.respond({ name: rsc("/us/a"), responseStatus: undefined, duration: 300 })
    await drain(h, 2, false)
    expect(h.prefetched).toEqual(["/us/a", "/us/b"])
  })

  it("skips routes Next already fetched (no request, no wait)", async () => {
    const h = harness()
    h.earlier.push({ name: rsc(FLOWER), duration: 100, transferSize: 50_000, responseStatus: 200 })
    startFirstVisitPreload(h.deps, "full")
    h.runIdle()
    expect(h.prefetched).toEqual([VAPES])
  })

  it("skips a route whose response arrived after it started but before its turn", async () => {
    const h = harness()
    startFirstVisitPreload(h.deps, "full")
    h.respond({ name: rsc(VAPES) })
    h.runIdle()
    h.respond({ name: rsc(FLOWER) })
    await drain(h, 3, false)
    expect(h.prefetched).toEqual([FLOWER, "/us/categories/edibles"])
  })

  it("pauses while the tab is hidden and resumes when it is shown", async () => {
    const h = harness()
    startFirstVisitPreload(h.deps, "full")
    h.setHidden(true)
    await drain(h)
    expect(h.prefetched).toEqual([])
    h.setHidden(false)
    await drain(h)
    expect(h.prefetched).toEqual([FLOWER, VAPES])
  })

  it("waits while the shopper scrolls", async () => {
    const h = harness()
    startFirstVisitPreload(h.deps, "full")
    h.fire("scroll")
    h.runIdle()
    expect(h.prefetched).toEqual([])
    await drain(h)
    expect(h.prefetched).toEqual([FLOWER, VAPES])
  })

  it("a touch that turns into a scroll (pointerdown then pointercancel) only pauses, it does not end route preloading", async () => {
    const h = harness()
    startFirstVisitPreload(h.deps, "full")
    h.fire("pointerdown")
    h.fire("touchstart")
    h.fire("pointercancel")
    h.fire("scroll")
    h.runIdle()
    expect(h.prefetched).toEqual([])
    await drain(h)
    expect(h.prefetched).toEqual([FLOWER, VAPES])
  })

  it("a pointerdown alone pauses for a second", async () => {
    const h = harness()
    startFirstVisitPreload(h.deps, "full")
    h.fire("pointerdown")
    h.runIdle()
    expect(h.prefetched).toEqual([])
    h.advance(1000)
    h.runIdle()
    expect(h.prefetched).toEqual([FLOWER])
  })

  for (const event of ["click", "keydown"]) {
    it(`starts nothing more after the first ${event} and stops observing`, async () => {
      const h = harness()
      startFirstVisitPreload(h.deps, "full")
      h.runIdle()
      h.fire(event)
      await drain(h)
      expect(h.prefetched).toEqual([FLOWER])
      expect(h.observing()).toBe(0)
    })
  }

  it("stops the rest of the queue when the shopper navigates away", async () => {
    const h = harness()
    startFirstVisitPreload(h.deps, "full")
    h.runIdle()
    h.setPath(FLOWER)
    await drain(h)
    expect(h.prefetched).toEqual([FLOWER])
  })

  it("can be cancelled, and then starts nothing more and stops observing", async () => {
    const h = harness()
    const cancel = startFirstVisitPreload(h.deps, "full")
    h.runIdle()
    expect(h.observing()).toBe(1)
    cancel()
    await drain(h)
    expect(h.prefetched).toEqual([FLOWER])
    expect(h.observing()).toBe(0)
  })

  it("does nothing at all in mode none", async () => {
    const h = harness()
    startFirstVisitPreload(h.deps, "none")
    await drain(h)
    expect(h.prefetched).toEqual([])
    expect(h.idleQueue).toEqual([])
    expect(h.observing()).toBe(0)
  })
})

describe("runFirstVisitPreload", () => {
  beforeEach(() => sessionStorage.clear())
  it("does nothing when the shopper has already left the page it was planned for", () => {
    jest.useFakeTimers()
    try {
      document.body.innerHTML = `<a href="/us/categories/flower">Flower</a>`
      const router = { prefetch: jest.fn() }
      const stop = runFirstVisitPreload(router, "us", "/us/somewhere-else")
      jest.advanceTimersByTime(20_000)
      stop()
      expect(router.prefetch).not.toHaveBeenCalled()
    } finally {
      jest.useRealTimers()
    }
  })
  it("runs when the shopper is still on the page it was planned for", () => {
    jest.useFakeTimers()
    try {
      document.body.innerHTML = `<a href="/us/categories/flower">Flower</a>`
      const router = { prefetch: jest.fn() }
      const stop = runFirstVisitPreload(router, "us", location.pathname)
      jest.advanceTimersByTime(20_000)
      stop()
      expect(router.prefetch).toHaveBeenCalledWith("/us/categories/flower")
    } finally {
      jest.useRealTimers()
    }
  })
})
