import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"
import { chromium } from "playwright"

const require = createRequire(import.meta.url)
const [base, endpoint, output] = process.argv.slice(2)
if (!base || !endpoint) {
  throw new Error("Usage: node loading.browser.spec.mjs <storefront-url> <chrome-cdp-url> [output-directory]")
}
for (const value of [base, endpoint]) {
  assert(["127.0.0.1", "localhost", "[::1]"].includes(new URL(value).hostname), "Use private loopback services only")
}
const origin = new URL(base).origin
const axeSource = fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8")
const browser = await chromium.connectOverCDP(endpoint)
try {
  for (const width of [375, 1440]) for (const theme of ["light", "dark"]) {
    let release
    const pending = new Promise((resolve) => { release = resolve })
    const context = await browser.newContext({
      viewport: { width, height: width === 375 ? 812 : 900 },
      isMobile: width === 375,
      hasTouch: width === 375,
      colorScheme: theme,
      serviceWorkers: "block",
      bypassCSP: true,
    })
    try {
      await context.route("**/*", async (route) => {
        const url = new URL(route.request().url())
        const image = url.pathname === "/_next/image"
          ? new URL(url.searchParams.get("url") || "/", origin)
          : null
        // Never follow fixture artwork to a different service or external host.
        if (url.origin !== origin || (image && image.origin !== origin)) return route.abort()
        if (url.pathname === "/api/catalog") {
          await pending
          return route.abort("failed")
        }
        return route.continue()
      })
      await context.addCookies([{ name: "rf_age_ok", value: "1", url: base }])
      const page = await context.newPage()
      await page.goto(new URL("/us/store", base).href, { waitUntil: "networkidle", timeout: 180000 })
      await page.evaluate((theme) => { document.documentElement.dataset.theme = theme }, theme)
      assert(await page.getByTestId("product-wrapper").count() > 0, "Use a catalog fixture with products")
      await page.getByTestId("catalog-search").fill("flower")
      await page.locator('[data-testid="results"][aria-busy="true"]').waitFor()
      await page.addScriptTag({ content: axeSource })
      const violations = await page.evaluate(async () => (
        await window.axe.run(document, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
        })
      ).violations.map((violation) => ({ id: violation.id, nodes: violation.nodes.length })))
      if (output) {
        fs.mkdirSync(output, { recursive: true })
        await page.screenshot({ path: path.join(output, `store-loading-${width}-${theme}.png`) })
      }
      assert.deepEqual(violations, [], `${width} ${theme}: pending results retain AA contrast`)
      assert.equal(await page.getByTestId("products-list").evaluate((element) => getComputedStyle(element).opacity), "1")
      await page.getByRole("status").filter({ hasText: "Updating products..." }).waitFor()
      console.log(`${width} ${theme}: pending catalog request, readable cards, loading status, axe 0`)
      release()
      await page.getByRole("alert").filter({ hasText: "We could not load these products." }).waitFor()
      const failedViolations = await page.evaluate(async () => (
        await window.axe.run(document, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
        })
      ).violations.map((violation) => ({ id: violation.id, nodes: violation.nodes.length })))
      if (output) {
        await page.screenshot({ path: path.join(output, `store-error-${width}-${theme}.png`) })
      }
      assert.deepEqual(failedViolations, [], `${width} ${theme}: retained results keep AA contrast after failure`)
      assert.equal(await page.getByTestId("result-count").count(), 0)
      assert.equal(await page.getByTestId("empty-state").count(), 0)
      assert.equal(await page.getByTestId("show-more").count(), 0)
      assert(await page.getByTestId("product-wrapper").count() > 0)
      console.log(`${width} ${theme}: failed request, readable retained cards, honest error, axe 0`)
    } finally {
      release()
      await context.close()
    }
  }
} finally {
  await browser.close()
}
