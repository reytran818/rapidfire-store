import { chromium } from "playwright"

/**
 * First visit, then the next tap: how long from the tap until the new content is painted.
 * Each run is a fresh browser context (cold HTTP cache, no service worker yet): load the home page with the age
 * cookie set, then behave like a phone shopper: a touch swipe down 1.5 s after load and another at 4 s (real touch
 * gestures through CDP, so the browser sends pointerdown, then pointercancel as the scroll starts), then look at the
 * screen until `idleMs` after load (the background preload, when present, runs then), tap one destination on screen and
 * time it. NO_SCROLL=1 skips the swipes (the earlier, idle-only measurement). The browser and the production storefront must already be running
 * on private loopback ports.
 *
 * Usage: node scripts/measure-navigation.mjs <storefront-url> <chrome-cdp-url> [runs] [idleMs] [--save-data]
 */
const args = process.argv.slice(2)
const saveData = args.includes("--save-data")
const [base, endpoint, runsArg = "3", idleArg = "12000"] = args.filter((a) => !a.startsWith("--"))
if (!base || !endpoint) throw new Error("Usage: node scripts/measure-navigation.mjs <storefront-url> <chrome-cdp-url> [runs] [idleMs] [--save-data]")
for (const value of [base, endpoint]) {
  const url = new URL(value)
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) throw new Error("Use private loopback services only")
}
const only = (process.env.ONLY ?? "").split(",").filter(Boolean)

// Chrome DevTools "Fast 4G": 9 Mbps down, 1.5 Mbps up, 60 ms RTT times DevTools' 2.75 adjustment = 165 ms.
const profile = { scroll: !process.env.NO_SCROLL, network: "Fast 4G (165 ms, 9 Mbps down, 1.5 Mbps up)", latencyMs: 165, downloadBps: 9_000_000, uploadBps: 1_500_000, cpuSlowdown: 4, viewport: { width: 375, height: 812 }, runs: Number(runsArg), idleMs: Number(idleArg), saveData }

const listing = (path) => `location.pathname === ${JSON.stringify(path)} && !!document.querySelector("main h1") && !!document.querySelector('main [data-testid="product-wrapper"]')`
const format = (i) => `document.querySelectorAll('nav[aria-label="Product categories"] a')[${i}]`
const categoryReady = () => `location.pathname === window.rfTarget && !!document.querySelector("main h1") && !!document.querySelector('main [data-testid="product-wrapper"]')`
const scenarios = {
  store: { tap: 'a[href="/us/store"]', ready: listing("/us/store") },
  // "Find your format" on home: the first two are the ones the preload warms, the third is the control.
  category: { pick: format(0), ready: categoryReady() },
  category2: { pick: format(1), ready: categoryReady() },
  category3: { pick: format(2), ready: categoryReady() },
  brands: { tap: 'a[href="/us/brands"]', ready: `location.pathname === "/us/brands" && !!document.querySelector("main h1") && !!document.querySelector('main a[href^="/us/brands/"]')` },
  brand: { tap: 'main a[href^="/us/brands/"]', ready: `location.pathname.startsWith("/us/brands/") && !!document.querySelector("main h1") && !!document.querySelector('main [data-testid="product-wrapper"]')` },
  // The first product title link on screen after the swipes (the sheet the shopper can see).
  sheet: { start: "/us/store", pick: `[...document.querySelectorAll('main [data-testid="product-wrapper"] [data-testid="product-title"] a')].find((a) => { const b = a.getBoundingClientRect(); return b.top > 60 && b.bottom < innerHeight - 80 })`, ready: `!!document.querySelector('[role="dialog"] [data-testid="product-title"]') && !!document.querySelector('[role="dialog"] [data-testid="product-price"]')` },
  product: { document: true },
  bag: { bag: true },
}

// A phone's user agent: the lane browser says HeadlessChrome, which the storefront treats as a crawler.
const MOBILE_UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
const browser = await chromium.connectOverCDP(endpoint)
const results = {}

async function firstVisit(context, { start = "/us", preloadOff = false } = {}) {
  await context.addCookies([{ name: "rf_age_ok", value: "1", url: base }])
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  await cdp.send("Network.enable")
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: profile.latencyMs, downloadThroughput: profile.downloadBps / 8, uploadThroughput: profile.uploadBps / 8 })
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: profile.cpuSlowdown })
  if (saveData) await cdp.send("Network.setExtraHTTPHeaders", { headers: { "Save-Data": "on" } })
  await page.addInitScript(() => {
    window.rfPointer = { pointerdown: 0, pointercancel: 0, click: 0 }
    for (const type of Object.keys(window.rfPointer)) addEventListener(type, () => { window.rfPointer[type]++ }, { capture: true, passive: true })
  })
  const requests = new Map()
  let phase = "first"
  cdp.on("Network.requestWillBeSent", (e) => {
    requests.set(e.requestId, { phase, url: e.request.url, type: e.type, purpose: e.request.headers?.["Sec-Purpose"] ?? e.request.headers?.Purpose ?? "", rsc: !!(e.request.headers?.RSC || e.request.headers?.rsc), bytes: 0, from: "network" })
  })
  cdp.on("Network.responseReceived", (e) => {
    const r = requests.get(e.requestId)
    if (!r) return
    r.status = e.response.status
    // A request the worker passed on to the network is still network; only its own cache counts as warm.
    if (e.response.fromServiceWorker && e.response.serviceWorkerResponseSource && e.response.serviceWorkerResponseSource !== "network") r.from = `sw-${e.response.serviceWorkerResponseSource}`
    if (e.response.fromDiskCache) r.from = "disk-cache"
    if (e.response.fromPrefetchCache) r.from = "prefetch-cache"
  })
  cdp.on("Network.requestServedFromCache", (e) => { const r = requests.get(e.requestId); if (r) r.from = "memory-cache" })
  cdp.on("Network.loadingFinished", (e) => { const r = requests.get(e.requestId); if (r) r.bytes = e.encodedDataLength })
  // A/B on one build: the preload runs once per session, so a session that already claimed it is the "off" arm.
  if (preloadOff) await page.addInitScript(() => { try { sessionStorage.setItem("rf-first-visit-preload", "1") } catch {} })
  await page.addInitScript((sd) => {
    if (sd) Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true, effectiveType: "4g", addEventListener() {}, removeEventListener() {} } })
    window.rfMetrics = { lcpMs: 0, cls: 0, tbt: 0, fcp: 0 }
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) window.rfMetrics.lcpMs = entry.startTime }).observe({ type: "largest-contentful-paint", buffered: true })
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.rfMetrics.cls += entry.value }).observe({ type: "layout-shift", buffered: true })
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) if (entry.name === "first-contentful-paint") window.rfMetrics.fcp = entry.startTime }).observe({ type: "paint", buffered: true })
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) window.rfMetrics.tbt += Math.max(0, entry.duration - 50) }).observe({ type: "longtask", buffered: true })
  }, saveData)
  const errors = []
  page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)))
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)) })
  const response = await page.goto(new URL(start, base).href, { waitUntil: "load", timeout: 120000 })
  if (!response?.ok()) throw new Error(`home: HTTP ${response?.status()}`)
  const atLoad = await page.evaluate(() => ({ ...window.rfMetrics }))
  const firstPage = [...requests.values()].filter((r) => r.phase === "first")
  const firstBytes = firstPage.reduce((s, r) => s + r.bytes, 0)
  phase = "idle"
  const loadedAt = Date.now()
  const entriesAtLoad = await page.evaluate(() => performance.getEntriesByType("resource").length)
  if (!process.env.NO_SCROLL) {
    for (const at of [1500, 4000]) {
      await page.waitForTimeout(Math.max(0, at - (Date.now() - loadedAt)))
      // A real touch swipe: Chrome sends pointerdown, then pointercancel once it decides the touch is a scroll.
      await cdp.send("Input.synthesizeScrollGesture", { x: 187, y: 600, yDistance: -300, gestureSourceType: "touch", speed: 800 })
    }
  }
  await page.waitForTimeout(Math.max(0, profile.idleMs - (Date.now() - loadedAt)))
  const after = await page.evaluate(() => ({ ...window.rfMetrics }))
  const pointer = await page.evaluate(() => ({ ...window.rfPointer, entries: performance.getEntriesByType("resource").length }))
  const idle = [...requests.values()].filter((r) => r.phase === "idle")
  return {
    page, cdp, requests, errors,
    setPhase: (p) => { phase = p },
    pointer: { ...pointer, entriesAtLoad },
    first: { lcpMs: Math.round(after.lcpMs), cls: Number(after.cls.toFixed(4)), tbtMs: Math.round(after.tbt), tbtAtLoadMs: Math.round(atLoad.tbt), fcpMs: Math.round(after.fcp), requests: firstPage.length, bytes: firstBytes },
    idle: { requests: idle.length, bytes: idle.reduce((s, r) => s + r.bytes, 0), rsc: idle.filter((r) => r.rsc || /_rsc=/.test(r.url)).length, images: idle.filter((r) => r.type === "Image").length, productJson: idle.filter((r) => r.url.includes("/api/product-detail/")).length, backend: idle.filter((r) => new URL(r.url).port === (process.env.BACKEND_PORT ?? "12120")).length, list: idle.filter((r) => r.rsc || /_rsc=|product-detail|\.js/.test(r.url)).map((r) => `${r.bytes} ${r.from} ${r.url.replace(base, "").slice(0, 80)}`) },
  }
}

async function timeTap(page, tap, ready, pick) {
  const started = Date.now()
  try {
    return await timeTapInPage(page, tap, ready, pick)
  } catch (error) {
    // A failed RSC fetch makes Next fall back to a full page load, which ends the page's own timer: time it from here.
    // A full page load during the tap (a failed RSC fetch, or the service worker reloading a silent window on its first
    // install) is not a client navigation: the run is kept but left out of the medians.
    if (!/Execution context was destroyed/.test(String(error))) throw error
    return { error: "page reloaded", afterMs: Date.now() - started }
  }
}

async function timeTapInPage(page, tap, ready, pick) {
  return page.evaluate(async ({ tap, ready, pick }) => {
    const el = pick ? new Function(`return (${pick})`)() : document.querySelector(tap)
    if (!el) return { error: `no element ${tap ?? pick}` }
    window.rfTarget = new URL(el.href, location.href).pathname
    const check = new Function(`return (${ready})`)
    const start = performance.now()
    el.click()
    return new Promise((resolve) => {
      const deadline = start + 30000
      const poll = () => {
        if (check()) {
          requestAnimationFrame(() => {
            const painted = performance.now() - start
            const img = document.querySelector('[role="dialog"] img, main [data-testid="product-wrapper"] img')
            if (!img || img.complete) return resolve({ contentMs: Math.round(painted), imageMs: Math.round(performance.now() - start) })
            const end = () => resolve({ contentMs: Math.round(painted), imageMs: Math.round(performance.now() - start) })
            img.addEventListener("load", end, { once: true })
            img.addEventListener("error", end, { once: true })
            setTimeout(end, 15000)
          })
          return
        }
        if (performance.now() > deadline) return resolve({ error: "timeout" })
        requestAnimationFrame(poll)
      }
      poll()
    })
  }, { tap, ready, pick })
}

const summarizeNav = (requests) => {
  const nav = [...requests.values()].filter((r) => r.phase === "nav")
  return {
    requests: nav.length,
    network: nav.filter((r) => r.from === "network").length,
    warm: nav.filter((r) => r.from !== "network").length,
    bytes: nav.reduce((s, r) => s + r.bytes, 0),
    kinds: nav.map((r) => `${r.from === "network" ? "" : "[" + r.from + "] "}${r.type}${r.rsc || /_rsc=/.test(r.url) ? " rsc" : ""} ${r.url.replace(base, "").replace(/^(https?:\/\/[^/]+)/, "").slice(0, 90)}`),
  }
}

try {
  for (const [name, s] of Object.entries(scenarios)) {
    if (only.length && !only.includes(name)) continue
    const runs = []
    // AB=1: every run measures both arms back to back on the same build, alternating which goes first, so machine load
    // hits both alike. The arm is recorded on the run.
    const arms = process.env.AB ? ["off", "on"] : ["on"]
    for (let i = 0; i < profile.runs * arms.length; i++) {
      const run = Math.floor(i / arms.length)
      const arm = arms[(i + run) % arms.length]
      // BLOCK_SW=1: no service worker, so every request is seen with its bytes (once the worker controls the page, the
      // requests it passes on report 0 bytes to the page's DevTools session). Use it for byte counts, not tap times.
      const context = await browser.newContext({ serviceWorkers: process.env.BLOCK_SW ? "block" : "allow", viewport: profile.viewport, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: "light", userAgent: MOBILE_UA })
      try {
        try {
        const v = await firstVisit(context, { start: s.start, preloadOff: arm === "off" })
        const { page } = v
        let tap
        if (s.document) {
          const handle = await page.evaluate(() => document.querySelector('main [data-testid="product-wrapper"] [data-testid="product-title"] a')?.getAttribute("href"))
          v.setPhase("nav")
          const start = Date.now()
          await page.goto(new URL(handle, base).href, { waitUntil: "domcontentloaded", timeout: 60000 })
          await page.waitForSelector('main [data-testid="product-title"]', { timeout: 60000 })
          const contentMs = Date.now() - start
          await page.waitForLoadState("load")
          const lcp = await page.evaluate(() => new Promise((r) => new PerformanceObserver((l) => { const e = l.getEntries(); r(e[e.length - 1]?.startTime ?? 0) }).observe({ type: "largest-contentful-paint", buffered: true })))
          tap = { contentMs, lcpMs: Math.round(lcp) }
        } else if (s.bag) {
          await page.evaluate(() => document.querySelector('main [data-testid="tile-price-button"]')?.click())
          await page.waitForFunction(() => /[1-9]/.test(document.querySelector('[data-testid="tab-bag-count"]')?.textContent ?? ""), null, { timeout: 60000 })
          await page.waitForTimeout(4000)
          v.setPhase("nav")
          const sheet = await timeTap(page, '[data-testid="tab-bag"]', `!!document.querySelector('[role="dialog"] a[data-testid="checkout-button"]')`)
          const checkout = await timeTap(page, '[role="dialog"] a[data-testid="checkout-button"]', `location.pathname === "/us/checkout" && !!document.querySelector('main input')`)
          tap = { sheetMs: sheet.contentMs ?? sheet.error, checkoutMs: checkout.contentMs ?? checkout.error }
        } else {
          v.setPhase("nav")
          tap = await timeTap(page, s.tap, s.ready, s.pick)
          tap.target = await page.evaluate(() => window.rfTarget ?? location.pathname)
        }
        await page.waitForTimeout(1500)
        runs.push({ arm, pointer: v.pointer, first: v.first, idle: v.idle, tap, nav: summarizeNav(v.requests), errors: v.errors })
        } catch (error) {
          if (!/Execution context was destroyed/.test(String(error))) throw error
          runs.push({ arm, excluded: "page reloaded", first: {}, idle: {}, tap: {}, nav: {} })
        }
      } finally {
        await context.close()
      }
    }
    const med = (f, arm) => { const xs = runs.filter((r) => !arm || r.arm === arm).map(f).filter((x) => typeof x === "number").sort((a, b) => a - b); return xs.length ? xs[Math.floor(xs.length / 2)] : null }
    const byArm = Object.fromEntries(arms.map((a) => [a, {
      tapMs: med((r) => r.tap.contentMs ?? r.tap.sheetMs, a), excluded: runs.filter((r) => r.arm === a && (r.excluded || r.tap.error)).length, checkoutMs: med((r) => r.tap.checkoutMs, a),
      lcpMs: med((r) => r.first.lcpMs, a), cls: med((r) => r.first.cls, a), tbtAtLoadMs: med((r) => r.first.tbtAtLoadMs, a), tbtWithIdleMs: med((r) => r.first.tbtMs, a),
      firstBytes: med((r) => r.first.bytes, a), idleRequests: med((r) => r.idle.requests, a), idleBytes: med((r) => r.idle.bytes, a), idleRsc: med((r) => r.idle.rsc, a), idleProductJson: med((r) => r.idle.productJson, a),
    }]))
    results[name] = {
      arms: byArm,
      median: {
        tapContentMs: med((r) => r.tap.contentMs ?? r.tap.sheetMs), tapImageMs: med((r) => r.tap.imageMs ?? r.tap.lcpMs), checkoutMs: med((r) => r.tap.checkoutMs),
        firstLcpMs: med((r) => r.first.lcpMs), firstCls: med((r) => r.first.cls), firstTbtMs: med((r) => r.first.tbtMs), firstBytes: med((r) => r.first.bytes),
        idleRequests: med((r) => r.idle.requests), idleBytes: med((r) => r.idle.bytes), navRequests: med((r) => r.nav.requests), navNetwork: med((r) => r.nav.network),
      },
      runs,
    }
    console.error(`${name}: ${JSON.stringify(process.env.AB ? results[name].arms : results[name].median)}`)
  }
  console.log(JSON.stringify({ profile, results }, null, 2))
} finally {
  await browser.close()
}
