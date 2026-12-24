import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"

// A real-catalog production check. Attach to the lane browser; never launch one,
// create shopper records, substitute catalog responses or submit a commerce form.
const require = createRequire(import.meta.url)
const { chromium } = require("playwright")
const port = Number(process.env.LANE_STOREFRONT_PORT)
const chrome = Number(process.env.LANE_CHROME_PORT)
assert(port >= 12000 && port <= 12999 && chrome >= 12000 && chrome <= 12999)
assert(process.env.LANE_OUT)
const origin = `http://127.0.0.1:${port}`
const label = process.env.ARCADE_CAPTURE_LABEL || "arcade"
const out = process.env.LANE_OUT
const shots = path.join(out, "shots")
fs.mkdirSync(shots, { recursive: true })
const axe = fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8")
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${chrome}`)
const results = []
const modes = process.env.ARCADE_MODES ? JSON.parse(process.env.ARCADE_MODES) : process.env.ARCADE_QUICK ? [{ width: 375, theme: "light", text: Number(process.env.ARCADE_TEXT_PERCENT || 100), motion: "no-preference" }] :
  [375, 1440, 320].flatMap(width => ["light", "dark"].flatMap(theme => [
    { width, theme, text: 100, motion: "no-preference" },
    { width, theme, text: 200, motion: "no-preference" },
    { width, theme, text: 100, motion: "reduce" },
  ]))

try {
  for (const mode of modes) {
    const context = await browser.newContext({
      viewport: { width: mode.width, height: mode.width < 768 ? 812 : 900 },
      deviceScaleFactor: 1, isMobile: mode.width < 768, hasTouch: mode.width < 768,
      colorScheme: "light", reducedMotion: mode.motion, serviceWorkers: "block",
    })
    context.setDefaultTimeout(60000)
    await context.addCookies([{ name: "rf_age_ok", value: "1", url: origin }])
    await context.addInitScript(({ theme, text }) => {
      localStorage.setItem("rf_theme", theme)
      const enlarge = () => { if (document.documentElement) document.documentElement.style.fontSize = `${text}%` }
      new MutationObserver(enlarge).observe(document, { childList: true })
      enlarge()
    }, mode)
    let page = await context.newPage()
    let errors = []
    // Fail on requests outside the assigned services, without contacting them.
    await context.route("**/*", route => {
      const url = new URL(route.request().url())
      const allowed = target => ["data:", "blob:"].includes(target.protocol) ||
        (["127.0.0.1", "localhost"].includes(target.hostname) &&
          [String(port), String(process.env.LANE_BACKEND_PORT), "12190"].includes(target.port))
      const imageSource = url.pathname === "/_next/image" && url.searchParams.get("url")
      if (imageSource && !allowed(new URL(imageSource, origin))) {
        errors.push("Blocked an image proxy request to a non-lane source")
        return route.abort()
      }
      if (allowed(url)) return route.continue()
      errors.push(`Blocked non-lane request: ${url.origin}`)
      return route.abort()
    })
    try {
      await page.goto(`${origin}/us`, { waitUntil: "domcontentloaded", timeout: 60000 })
      const links = await page.locator("a[href]").evaluateAll(nodes => nodes.map(node => node.getAttribute("href")))
      const category = links.find(href => /^\/us\/categories\//.test(href))
      const product = links.find(href => /^\/us\/products\//.test(href))
      const brand = links.find(href => /^\/us\/brands\//.test(href))
      assert(category && product && brand, "The real catalog must supply category, product and brand links")
      const states = [
        ["home", "/us"], ["category", category], ["filters", "/us/store"],
        ["store", "/us/store"], ["product", product], ["product-popup", category],
        ["cart", "/us/cart"], ["checkout", "/us/checkout?step=address"], ["account", "/us/account"],
        ["reset-password", "/us/account/reset-password"], ["brands", "/us/brands"],
        ["brand", brand], ["deals", "/us/deals"], ["affiliates", "/us/affiliates"],
        ["menu", "/us/store"],
        ...JSON.parse(process.env.ARCADE_EXTRA_ROUTES || "[]"),
      ].filter(([name]) => !process.env.ARCADE_ROUTES || process.env.ARCADE_ROUTES.split(",").includes(name))
      for (const [name, route] of states) {
        // Isolate initial hydration from requests left by the preceding page.
        // Client navigation and Back are exercised separately in the motion clips.
        await page.close()
        page = await context.newPage()
        errors = []
        const pageErrors = errors
        page.on("pageerror", error => pageErrors.push(error.message))
        page.on("console", message => { if (message.type() === "error") pageErrors.push(message.text()) })
        page.on("response", response => {
          if (response.status() >= 400) pageErrors.push(`HTTP ${response.status()} ${new URL(response.url()).pathname}`)
        })
        try {
          await context.clearCookies({ name: "_medusa_cart_id" })
          if (["cart", "checkout"].includes(name) && process.env.ARCADE_CART_ID) {
            await context.addCookies([{ name: "_medusa_cart_id", value: process.env.ARCADE_CART_ID, url: origin, httpOnly: true }])
          }
          const response = await page.goto(origin + route, { waitUntil: "domcontentloaded", timeout: 60000 })
          assert(response?.ok(), `${name}: HTTP ${response?.status()}`)
          const build = response.headers()["x-rf-build"]
          if (process.env.ARCADE_BUILD_ID) {
            assert.equal(build, process.env.ARCADE_BUILD_ID, "Capture the requested production artifact")
          }
          await page.locator("h1").first().waitFor()
          await page.waitForFunction(() => Object.keys(document).some(key => key.startsWith("__reactContainer")))
          const filterDialog = name === "filters" && await page.getByTestId("open-filters").isVisible()
          if (filterDialog) await page.getByTestId("open-filters").click()
          else if (name === "filters") await page.getByTestId("filter-groups").first().waitFor()
          if (name === "product-popup") await page.getByTestId("product-link").first().click()
          if (name === "menu") await page.getByTestId("nav-menu-button").click()
          // Headless UI's dialog root has no box; its fixed panel is the visible surface.
          if (filterDialog) await page.getByTestId("filter-sheet").waitFor()
          if (name === "product-popup") {
            await page.getByTestId("product-modal").waitFor()
            await page.getByTestId("product-modal").getByTestId("product-container").waitFor()
          }
          if (name === "menu") await page.getByTestId("nav-menu-popup").waitFor()
          await page.evaluate(() => document.fonts.ready)
          await page.waitForFunction(() => [...document.images].every(img => {
            const box = img.getBoundingClientRect()
            const visible = box.width > 0 && box.height > 0 && box.bottom > 0 &&
              box.top < innerHeight && box.right > 0 && box.left < innerWidth
            return !visible || (img.complete && img.naturalWidth > 0)
          }))
          await page.waitForTimeout(500)
          await page.addScriptTag({ content: axe })
          const measurements = await page.evaluate(async () => ({
            title: document.title,
            robots: document.querySelector('meta[name="robots"]')?.getAttribute("content") || "",
            canonical: document.querySelector('link[rel="canonical"]')?.getAttribute("href") || "",
            layoutWidth: innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            textSize: getComputedStyle(document.documentElement).fontSize,
            theme: document.documentElement.dataset.theme || "light",
            level: document.querySelector("#main-content")?.getAttribute("data-rf-arcade"),
            calm: !!document.querySelector('[data-rf-arcade-route="1"]'),
            overflowNodes: [...document.querySelectorAll("main *")].filter(node => {
              const box = node.getBoundingClientRect()
              return box.width > 0 && box.right > document.documentElement.clientWidth + 1 &&
                !node.closest('.snap-rail, [data-rf-overlay]')
            }).slice(0, 12).map(node => ({ tag: node.tagName, className: node.className })),
            violations: (await window.axe.run(document, {
              runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
            })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })),
          }))
          const key = `${label}-${name}-${mode.width}-${mode.theme}-${mode.text}-${mode.motion}`
          await page.screenshot({ path: path.join(shots, `${key}.png`), animations: "allow" })
          if (["cart", "checkout"].includes(name) && process.env.ARCADE_CART_ID) {
            await page.getByTestId("product-row").first().screenshot({ path: path.join(shots, `${key}-item.png`) })
          }
          if (["home", "store"].includes(name)) {
            await page.keyboard.press("Tab")
            await page.getByTestId("nav-menu-button").focus()
            const focus = await page.getByTestId("nav-menu-button").evaluate(node => ({
              visible: node.matches(":focus-visible"),
              width: getComputedStyle(node).outlineWidth,
              offset: getComputedStyle(node).outlineOffset,
            }))
            assert(focus.visible && parseFloat(focus.width) >= 2 && parseFloat(focus.offset) >= 2,
              "The Shop keyboard ring must remain 2px and outside the decorative edge")
          }
          assert.equal(measurements.theme, mode.theme, "The selected theme must survive hydration")
          assert.equal(parseFloat(measurements.textSize), mode.text === 200 ? 32 : 16, "The root text-size stress mode must remain applied")
          if (process.env.ARCADE_BROWSING_LEVEL && measurements.level) {
            assert.equal(measurements.level, process.env.ARCADE_BROWSING_LEVEL, "Capture the intended browsing level")
            if (process.env.ARCADE_BROWSING_LEVEL === "2") {
              assert(measurements.robots.includes("noindex"), "The level 2 preview must remain unindexed")
            }
          }
          if (/^\/us\/(account|cart|affiliates|about|help|legal)(\/|$)/.test(route)) {
            assert(measurements.calm, "Private and reading routes must retain their calm boundary")
          }
          const row = { name, route, build, ...mode, ...measurements, errors: [...new Set(errors)] }
          results.push(row)
          const ok = measurements.title && measurements.scrollWidth <= mode.width &&
            measurements.violations.length === 0 && row.errors.length === 0
          console.log(`${ok ? "PASS" : "FAIL"} ${key} title=${!!measurements.title} overflow=${measurements.scrollWidth - mode.width} axe=${measurements.violations.length} errors=${row.errors.length}`)
        } catch (error) {
          results.push({ name, route, ...mode, failure: error.message, errors })
          console.log(`FAIL ${name}: ${error.message.split("\n")[0]}`)
        }
        fs.writeFileSync(path.join(out, `${label}-sweep.json`), JSON.stringify(results, null, 2))
      }
    } finally {
      await context.close()
    }
  }
} finally {
  await browser.close()
}
assert(results.length > 0)
assert.equal(results.filter(row => row.failure || !row.title || row.scrollWidth > row.width || row.violations?.length || row.errors.length).length, 0, "Production states must have a title, no overflow, axe violations or console errors")
