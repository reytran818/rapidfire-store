import assert from "node:assert/strict"
import { chromium } from "playwright"

const [base, endpoint] = process.argv.slice(2)
if (!base || !endpoint) throw new Error("Usage: node title-tracking.browser.spec.mjs <storefront-url> <chrome-cdp-url>")
for (const value of [base, endpoint]) {
  assert(["127.0.0.1", "localhost", "[::1]"].includes(new URL(value).hostname), "Use private loopback services only")
}
const origin = new URL(base).origin
const browser = await chromium.connectOverCDP(endpoint)
try {
  for (const width of [375, 1440]) for (const theme of ["light", "dark"]) {
    const context = await browser.newContext({ viewport: { width, height: width === 375 ? 812 : 900 }, isMobile: width === 375, hasTouch: width === 375, colorScheme: theme, serviceWorkers: "block" })
    try {
      await context.route("**/*", (route) => {
        const url = new URL(route.request().url())
        const image = url.pathname === "/_next/image" ? new URL(url.searchParams.get("url") || "/", origin) : null
        return url.origin === origin && (!image || image.origin === origin) ? route.continue() : route.abort()
      })
      await context.addCookies([{ name: "rf_age_ok", value: "1", url: base }])
      const page = await context.newPage()
      await page.goto(new URL("/us/categories/flower", base).href, { waitUntil: "networkidle", timeout: 180000 })
      await page.evaluate((theme) => { document.documentElement.dataset.theme = theme }, theme)
      const section = page.locator('[data-testid="menu-section"][data-variant="tier"]').first()
      const heading = section.locator('[id^="menu-"]').first()
      const title = section.getByTestId("product-title").first()
      await title.waitFor()
      const headingTracking = await heading.evaluate((element) => parseFloat(getComputedStyle(element).letterSpacing) || 0)
      const titleTracking = await title.evaluate((element) => parseFloat(getComputedStyle(element).letterSpacing) || 0)
      assert(headingTracking > 0, "Tier headings keep their label tracking")
      assert.equal(titleTracking, 0, "Product names must not inherit tier-heading tracking")
      console.log(`${width} ${theme}: tracked tier heading, normal product-name spacing`)
    } finally {
      await context.close()
    }
  }
} finally {
  await browser.close()
}
