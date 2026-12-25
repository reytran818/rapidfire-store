// Deploy-swap check for the service worker (run by hand, not part of `npm run verify`):
//
//   LANE_SW_PORT=12023 lane-heavy node e2e/sw-deploy/run.mjs
//   (LANE_CHROME=<path to a Chrome> when there is none in ~/.cache/lane-browsers)
//
// A tiny fixture server stands in for the storefront. It serves the REAL public/sw.js (with the build id written in,
// as app/api/sw does) and the REAL inline self-heal script, plus pages whose "app" chunk lives under
// /_next/static/<build>/ and exists only for the current build. A second build has different chunk names, the
// previous build's chunks 404. Chrome for Testing (lane-chrome's browser) loads build A, the server swaps to build B,
// and the next navigation must hydrate (the 21+ button works) with no manual cache clearing.
//
// Scenarios:
//   1. the worker that caused the incident (git base 08b972a, stale-while-revalidate) holds old HTML: the new worker
//      takes over by itself (update check -> activate) and the next visit gets the new build.
//   2. the fixed worker on both sides: the first navigation after the swap already hydrates.
//   3. stale HTML from the edge with no chunks behind it: the inline script unregisters the worker, clears the
//      caches and reloads exactly once.
//   4. a worker starts while a page is still waiting for its scripts and the shopper has moved on to another address: the
//      page is left alone (it was sent back to the address it was first opened with, out of the checkout).
import http from "node:http"
import fs from "node:fs"
import path from "node:path"
import os from "node:os"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { createRequire } from "node:module"

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, "../../../..")
const store = path.resolve(here, "../..")
const require = createRequire(path.join(store, "package.json"))
const { chromium } = require("playwright-core")

const PORT = Number(process.env.LANE_SW_PORT || 0)
if (!(PORT >= 12000 && PORT <= 12999)) throw new Error("set LANE_SW_PORT to a port in the lane range")

const TOKEN = "__RF_BUILD_ID__"
const swNow = fs.readFileSync(path.join(store, "public/sw.js"), "utf8")
const swLegacy = execFileSync("git", ["-C", root, "show", "08b972aaf8a71b19a39548e8508a03f128a907e0:apps/storefront/public/sw.js"], { encoding: "utf8" })
const healSource = fs.readFileSync(path.join(store, "src/lib/pwa/self-heal.ts"), "utf8")
const heal = healSource.match(/SELF_HEAL_BOOT = `([\s\S]*)`/)[1].replace("${HEAL_AFTER_MS}", "12000")

const state = { build: "A", legacyWorker: false, withHeal: true, brokenChunks: false, slowChunks: false, healReloads: 0 }

const page = (build) => `<!doctype html><html><head>${state.withHeal ? `<script>${heal}</script>` : ""}</head><body>
<button id="age" disabled>I am 21 or older</button><span id="state">dead</span>
<script src="/_next/static/${build}/app-${build}.js" async></script></body></html>`

// What the real bundle does after hydration: mark the document like React, enable the button, register the worker
// (build id in the URL like pwa-register).
const chunk = (build) => `
document["__reactContainer$x"] = {};
var b = document.getElementById("age"); b.disabled = false;
b.onclick = function () { document.getElementById("state").textContent = "ok-" + ${JSON.stringify(build)} };
navigator.serviceWorker.register("/sw.js?v=${build}", { scope: "/" });
function personal() { navigator.serviceWorker.controller && navigator.serviceWorker.controller.postMessage({ type: "rf-personal", value: false }) }
personal(); navigator.serviceWorker.ready.then(personal); navigator.serviceWorker.addEventListener("controllerchange", personal);
document.getElementById("state").textContent = "hydrated-" + ${JSON.stringify(build)};`

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
  const stamp = { "x-rf-build": state.build }
  if (url.pathname === "/sw.js") {
    const body = state.legacyWorker ? swLegacy : swNow.split(TOKEN).join(state.build)
    res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-cache, no-store, must-revalidate", ...stamp })
    return res.end(body)
  }
  const m = url.pathname.match(/^\/_next\/static\/([^/]+)\/app-[^/]+\.js$/)
  if (m) {
    if (m[1] !== state.build || state.brokenChunks) { res.writeHead(404, stamp); return res.end("gone") }
    // no-store: the browser HTTP cache must not hide the 404 that a chunk of a deleted build really gives.
    const send = () => { res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store", ...stamp }); res.end(chunk(m[1])) }
    return state.slowChunks ? setTimeout(send, 30000) : send()
  }
  if (url.pathname === "/offline.html" || url.pathname.startsWith("/brand/") || url.pathname.startsWith("/pwa/")) {
    res.writeHead(200, { "content-type": "text/html", ...stamp }); return res.end("offline")
  }
  if (url.pathname === "/us" || url.pathname === "/us/store") {
    res.writeHead(200, { "content-type": "text/html", "cache-control": "public, s-maxage=300, stale-while-revalidate=60", ...stamp })
    // brokenChunks models stale edge HTML: a page naming the previous build's chunks.
    return res.end(page(state.brokenChunks ? "OLD" : state.build))
  }
  res.writeHead(404); res.end()
})

const chromeDir = path.join(os.homedir(), ".cache/lane-browsers")
const find = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? find(path.join(dir, e.name)) : /^(chrome|chrome-headless-shell)$/.test(e.name) ? [path.join(dir, e.name)] : [])
const executablePath = process.env.LANE_CHROME || find(chromeDir).sort().at(-1)

let failed = 0
const check = (ok, what) => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); if (!ok) failed++ }
const text = (p) => p.textContent("#state")
const waitFor = async (fn, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 150)) } return false }
const controlled = (p) => p.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? null)

async function scenario(browser, name, fn) {
  const context = await browser.newContext()
  const p = await context.newPage()
  if (process.env.SW_DEBUG) {
    context.on("serviceworker", (w) => { console.log("     sw started", w.url()); w.on("console", (m) => console.log("     sw console", m.text())) })
    p.on("framenavigated", (f) => f === p.mainFrame() && console.log("     nav", f.url()))
    p.on("console", (m) => console.log("     console", m.text()))
  }
  console.log(`\n== ${name}`)
  try { await fn(p) } catch (e) { check(false, `${name}: ${e.message}`) }
  await context.close()
}

server.listen(PORT, "127.0.0.1", async () => {
  const browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--disable-gpu"] })
  const base = `http://127.0.0.1:${PORT}`
  try {
    await scenario(browser, "0. control: the old worker stays after a deploy and leaves a dead page (the incident)", async (p) => {
      state.build = "A"; state.legacyWorker = true; state.withHeal = false; state.brokenChunks = false
      await p.goto(`${base}/us`)
      check(await waitFor(async () => (await text(p)) === "hydrated-A"), "build A hydrates")
      await waitFor(async () => (await controlled(p)) !== null)
      await p.reload()
      await p.reload()
      await p.evaluate(() => caches.delete("rf-static-A"))
      state.build = "B" // the legacy worker keeps being served: its bytes never change
      await p.reload()
      await new Promise((r) => setTimeout(r, 4000))
      check((await text(p)) === "dead", "without the fix the page stays dead (cached HTML, chunks of A gone)")
    })

    await scenario(browser, "1. incident: the old stale-while-revalidate worker, then a deploy", async (p) => {
      state.build = "A"; state.legacyWorker = true; state.withHeal = false; state.brokenChunks = false
      await p.goto(`${base}/us`)
      check(await waitFor(async () => (await text(p)) === "hydrated-A"), "build A hydrates")
      await p.reload() // controlled by the legacy worker, which now caches /us
      await waitFor(async () => (await controlled(p)) !== null)
      await p.reload()
      check((await text(p)) === "hydrated-A", "A still hydrates through the old worker")
      // The incident: the chunks the cached HTML names were not on the device (never visited, evicted).
      await p.evaluate(() => caches.delete("rf-static-A"))
      state.build = "B"; state.legacyWorker = false; state.withHeal = true
      await p.reload() // the old worker answers with its cached HTML from the device: chunks of A are gone
      const dead = await waitFor(async () => (await text(p)) === "dead", 3000)
      console.log(`     (page right after the deploy: ${await text(p)})`)
      // The browser's update check on navigation; asked again every few seconds so the run does not depend on its schedule.
      let ticks = 0
      await waitFor(async () => {
        if (ticks++ % 20 === 0) await p.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r && r.update())).catch(() => {})
        return !(await p.evaluate(() => caches.keys())).some((n) => n.startsWith("rf-pages") && !n.endsWith("-B"))
      }, 45000)
      await p.goto(`${base}/us`)
      const healed = await waitFor(async () => (await text(p)) === "hydrated-B", 8000)
      check(healed, `the next visit gets build B without clearing anything (dead first: ${dead})`)
      await p.click("#age")
      check((await text(p)) === "ok-B", "the 21+ button works")
    })

    await scenario(browser, "2. fixed worker on both sides of a deploy", async (p) => {
      state.build = "A"; state.legacyWorker = false; state.withHeal = true; state.brokenChunks = false
      await p.goto(`${base}/us`)
      check(await waitFor(async () => (await text(p)) === "hydrated-A"), "build A hydrates")
      await waitFor(async () => (await controlled(p)) !== null)
      await p.reload()
      await p.reload()
      state.build = "B"
      await p.reload()
      check(await waitFor(async () => (await text(p)) === "hydrated-B", 8000), "first navigation after the swap hydrates build B")
      await p.click("#age")
      check((await text(p)) === "ok-B", "the 21+ button works")
      await p.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r && r.update()))
      const clean = await waitFor(async () => !(await p.evaluate(() => caches.keys())).some((n) => n.endsWith("-A")), 15000)
      check(clean, `no cache of build A is left (${(await p.evaluate(() => caches.keys())).join(", ")})`)
    })

    await scenario(browser, "3. stale HTML with no chunks: the inline script heals once", async (p) => {
      state.build = "B"; state.legacyWorker = false; state.withHeal = true; state.brokenChunks = true
      let loads = 0
      p.on("request", (r) => { if (r.isNavigationRequest() && r.url().endsWith("/us")) loads++ })
      await p.goto(`${base}/us`)
      await new Promise((r) => setTimeout(r, 4000))
      check(loads === 2, `reloaded exactly once, no loop (navigations: ${loads})`)
      const regs = await p.evaluate(() => navigator.serviceWorker.getRegistrations().then((r) => r.length))
      check(regs === 0, "service workers unregistered")
    })

    await scenario(browser, "4. the worker of a first visit leaves a page alone that is still starting", async (p) => {
      state.build = "B"; state.legacyWorker = false; state.withHeal = true; state.brokenChunks = false; state.slowChunks = true
      await p.goto(`${base}/us/store`, { waitUntil: "commit" }) // its script is under way, as on a slow line
      let loads = 0
      p.on("request", (r) => { if (r.isNavigationRequest()) loads++ })
      // What the page before this one had begun: the worker. And the shopper goes on, without a page load.
      await p.evaluate(() => { history.pushState(null, "", "/us/checkout?step=address"); return navigator.serviceWorker.register("/sw.js?v=B", { scope: "/" }).then(() => {}) })
      check(await waitFor(async () => (await controlled(p)) !== null), "the worker has started and serves the page")
      await new Promise((r) => setTimeout(r, 4000)) // it used to wait 2.5 s for an answer, then load the page's first address
      check(loads === 0 && p.url().endsWith("/us/checkout?step=address"), `the page was not loaded again and shows ${new URL(p.url()).pathname} (loads: ${loads})`)
      state.slowChunks = false
    })
  } finally {
    await browser.close()
    server.close()
  }
  console.log(failed ? `\n${failed} check(s) FAILED` : "\nall checks passed")
  process.exit(failed ? 1 : 0)
})
