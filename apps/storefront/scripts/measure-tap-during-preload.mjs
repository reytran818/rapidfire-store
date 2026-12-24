import { chromium } from "playwright"

/**
 * INP of a tap that lands while a route payload of the first-visit preload is being decoded, preload on vs off.
 * Each run is a fresh browser context on the same production build (phone, 4x CPU, Fast 4G); every run swipes once by
 * touch 1.5 s after load, like a phone shopper. "on": after the page has
 * loaded, wait for the next route payload (RSC) response (the preload's), then tap the Shop menu button at
 * once its response headers arrive (CDP), so the streaming Flight decode of that payload and the tap compete for the main thread. "off": the session is already
 * claimed (no preload); the tap lands at the same time after load as the median "on" tap. The interaction's latency is
 * read from Event Timing (the largest entry of that interaction: input delay + processing + presentation).
 * The browser and the production storefront must already be running on private loopback ports.
 *
 * Optional env: TAP_AFTER_MS (tap that long after the headers), ARMS=on (skip the "off" arm).
 * Usage: node scripts/measure-tap-during-preload.mjs <storefront-url> <chrome-cdp-url> [runs] [start-path]
 */
const [base, endpoint, runsArg = "5", start = "/us"] = process.argv.slice(2)
if (!base || !endpoint) throw new Error("Usage: node scripts/measure-tap-during-preload.mjs <storefront-url> <chrome-cdp-url> [runs] [start-path]")
for (const value of [base, endpoint]) {
  const url = new URL(value)
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) throw new Error("Use private loopback services only")
}
const runs = Number(runsArg)
// TAP_AFTER_MS: wait this long after the payload's headers before tapping (a tap later in the decode). ARMS=on to skip "off".
const tapAfterMs = Number(process.env.TAP_AFTER_MS ?? 0)
const onlyOn = process.env.ARMS === "on"
const MOBILE_UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
const TAP = '[data-testid="nav-menu-button"]'
const browser = await chromium.connectOverCDP(endpoint)

async function run(arm, offDelayMs) {
  const context = await browser.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: "light", userAgent: MOBILE_UA })
  try {
    await context.addCookies([{ name: "rf_age_ok", value: "1", url: base }])
    const page = await context.newPage()
    const cdp = await context.newCDPSession(page)
    await cdp.send("Network.enable")
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 165, downloadThroughput: 9_000_000 / 8, uploadThroughput: 1_500_000 / 8 })
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 })
    if (arm === "off") await page.addInitScript(() => { try { sessionStorage.setItem("rf-first-visit-preload", "1") } catch {} })
    await page.addInitScript(() => {
      window.rfTap = { entries: [] }
      new PerformanceObserver((list) => { for (const e of list.getEntries()) if (e.interactionId) window.rfTap.entries.push({ id: e.interactionId, name: e.name, duration: e.duration, delay: e.processingStart - e.startTime, processing: e.processingEnd - e.processingStart }) }).observe({ type: "event", durationThreshold: 16, buffered: true })
    })
    const loaded = Date.now()
    await page.goto(new URL(start, base).href, { waitUntil: "load", timeout: 120000 })
    // A phone shopper scrolls first: a real touch swipe 1.5 s after load (pointerdown, then pointercancel).
    await page.waitForTimeout(1500)
    await cdp.send("Input.synthesizeScrollGesture", { x: 187, y: 600, yDistance: -300, gestureSourceType: "touch", speed: 800 })
    let waitedMs
    let rsc = null
    if (arm === "on") {
      // The preload starts after load, two frames and the overlay idle loads: any RSC answer from here on is its.
      // Tap as soon as its headers arrive, so the tap lands while the body streams in and is decoded.
      rsc = await new Promise((resolve) => {
        const timeout = setTimeout(() => { cdp.off("Network.responseReceived", on); resolve(null) }, 30000)
        function on(e) {
          if (!/_rsc=/.test(e.response.url)) return
          clearTimeout(timeout)
          cdp.off("Network.responseReceived", on)
          resolve({ path: new URL(e.response.url).pathname, status: e.response.status })
        }
        cdp.on("Network.responseReceived", on)
      })
    } else {
      await page.waitForTimeout(offDelayMs)
    }
    if (arm === "on" && rsc && tapAfterMs) await page.waitForTimeout(tapAfterMs)
    waitedMs = Date.now() - loaded
    await page.tap(TAP)
    await page.waitForTimeout(1500)
    const entries = await page.evaluate(() => window.rfTap.entries)
    const ids = [...new Set(entries.map((e) => e.id))]
    const last = entries.filter((e) => e.id === ids[ids.length - 1])
    const worst = last.sort((a, b) => b.duration - a.duration)[0]
    return { arm, waitedMs, rsc, inpMs: worst ? Math.round(worst.duration) : null, delayMs: worst ? Math.round(worst.delay) : null, processingMs: worst ? Math.round(worst.processing) : null, event: worst?.name }
  } finally {
    await context.close()
  }
}

const results = []
try {
  const on = []
  for (let i = 0; i < runs; i++) on.push(await run("on"))
  const waits = on.map((r) => r.waitedMs).sort((a, b) => a - b)
  const offDelay = Math.max(2000, waits[Math.floor(waits.length / 2)])
  const off = []
  if (!onlyOn) for (let i = 0; i < runs; i++) off.push(await run("off", offDelay))
  results.push(...on, ...off)
  const med = (xs) => { const v = xs.filter((x) => typeof x === "number").sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null }
  const max = (xs) => Math.max(...xs.filter((x) => typeof x === "number"))
  const summary = Object.fromEntries(["on", "off"].map((arm) => {
    const rs = results.filter((r) => r.arm === arm)
    return [arm, { inpMedianMs: med(rs.map((r) => r.inpMs)), inpMaxMs: max(rs.map((r) => r.inpMs)), inputDelayMedianMs: med(rs.map((r) => r.delayMs)), runs: rs.map((r) => r.inpMs), tapsDuringDecode: rs.filter((r) => r.rsc).length }]
  }))
  console.log(JSON.stringify({ profile: "375 px, DPR 2, 4x CPU, Fast 4G (165 ms, 9/1.5 Mbps), fresh context per run", summary, results }, null, 2))
} finally {
  await browser.close()
}
