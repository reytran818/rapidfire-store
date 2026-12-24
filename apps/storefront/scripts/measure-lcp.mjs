import { chromium } from "playwright"

// The browser and production storefront must already be running on private loopback ports.
const [base, endpoint, product = "rare-znackz", category = "flower"] = process.argv.slice(2)
if (!base || !endpoint) throw new Error("Usage: node scripts/measure-lcp.mjs <storefront-url> <chrome-cdp-url> [product-handle] [category-handle]")
for (const value of [base, endpoint]) {
  const url = new URL(value)
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) throw new Error("Use private loopback services only")
}
const profile = { method: "applied CDP", latencyMs: 150, downloadBps: 1600000, uploadBps: 750000, cpuSlowdown: 4, viewport: { width: 375, height: 812 }, runs: 3 }
const routes = {
  home: "/us",
  store: "/us/store",
  category: `/us/categories/${encodeURIComponent(category)}`,
  product: `/us/products/${encodeURIComponent(product)}`,
  search: "/us/search?q=flower",
}
const browser = await chromium.connectOverCDP(endpoint)
const results = {}
try {
  for (const [name, route] of Object.entries(routes)) {
    const runs = []
    for (let run = 0; run < profile.runs; run++) {
      const context = await browser.newContext({ viewport: profile.viewport, deviceScaleFactor: 1, isMobile: true, hasTouch: true, colorScheme: "light", serviceWorkers: "block" })
      try {
        await context.addCookies([{ name: "rf_age_ok", value: "1", url: base }])
        const page = await context.newPage()
        const cdp = await context.newCDPSession(page)
        await cdp.send("Network.enable")
        await cdp.send("Network.setCacheDisabled", { cacheDisabled: true })
        await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: profile.latencyMs, downloadThroughput: profile.downloadBps / 8, uploadThroughput: profile.uploadBps / 8 })
        await cdp.send("Emulation.setCPUThrottlingRate", { rate: profile.cpuSlowdown })
        await page.addInitScript(() => {
          window.rfMetrics = { lcpMs: 0, cls: 0, element: "" }
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              window.rfMetrics.lcpMs = entry.startTime
              window.rfMetrics.element = entry.element?.tagName ?? ""
            }
          }).observe({ type: "largest-contentful-paint", buffered: true })
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.rfMetrics.cls += entry.value
          }).observe({ type: "layout-shift", buffered: true })
        })
        const response = await page.goto(new URL(route, base).href, { waitUntil: "load", timeout: 120000 })
        if (!response?.ok()) throw new Error(`Route ${route}: HTTP ${response?.status()}`)
        await page.waitForTimeout(6000)
        runs.push(await page.evaluate(() => ({
          ...window.rfMetrics,
          ttfbMs: performance.getEntriesByType("navigation")[0].responseStart,
          scriptBytes: performance.getEntriesByType("resource").filter((e) => e.initiatorType === "script").reduce((s, e) => s + e.encodedBodySize, 0),
          fontBytes: performance.getEntriesByType("resource").filter((e) => /\.(woff2?|ttf)(\?|$)/.test(e.name)).reduce((s, e) => s + e.encodedBodySize, 0),
        })))
      } finally {
        await context.close()
      }
    }
    results[name] = { route, medianLcpMs: runs.map((r) => r.lcpMs).sort((a, b) => a - b)[1], runs }
    console.error(`${name}: median LCP ${results[name].medianLcpMs} ms`)
  }
  console.log(JSON.stringify({ profile, results }, null, 2))
} finally {
  await browser.close()
}
