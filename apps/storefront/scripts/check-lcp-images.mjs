import assert from "node:assert/strict"
import { chromium } from "playwright"

const [base, endpoint] = process.argv.slice(2)
if (!base || !endpoint) throw new Error("Usage: node scripts/check-lcp-images.mjs <storefront-url> <chrome-cdp-url>")
for (const value of [base, endpoint]) {
  assert(["127.0.0.1", "localhost", "[::1]"].includes(new URL(value).hostname), "Use private loopback services only")
}
const routes = ["/us", "/us/store", "/us/categories/flower", "/us/products/rare-znackz", "/us/search?q=flower"]
const browser = await chromium.connectOverCDP(endpoint)
try {
  for (const width of [375, 1440]) for (const route of routes) {
    const context = await browser.newContext({ viewport: { width, height: width === 375 ? 812 : 900 }, isMobile: width === 375, hasTouch: width === 375, deviceScaleFactor: 1, serviceWorkers: "block" })
    try {
      await context.addCookies([{ name: "rf_age_ok", value: "1", url: base }])
      const page = await context.newPage()
      const response = await page.goto(new URL(route, base).href, { waitUntil: "networkidle", timeout: 120000 })
      assert(response?.ok(), `HTTP failure for ${route}`)
      const images = await page.evaluate(() => {
        const tabbar = document.querySelector('[data-testid="tab-bar"]')?.getBoundingClientRect()
        const bottom = tabbar?.height ? tabbar.top : innerHeight
        return [...document.querySelectorAll('main [data-testid="product-wrapper"] img, main [data-testid="search-hit"] img, main [data-pdp-image] img')].map((image) => {
          const rect = image.getBoundingClientRect()
          return {
            visible: rect.top < bottom && rect.bottom > 0 && rect.left < innerWidth && rect.right > 0,
            priority: image.getAttribute("fetchpriority"),
            loading: image.getAttribute("loading"),
            sizes: image.getAttribute("sizes"),
            placeholder: image.currentSrc.startsWith("data:"),
            fit: getComputedStyle(image).objectFit,
          }
        })
      })
      const visible = images.filter((image) => image.visible)
      assert(visible.length > 0, `No above-fold fixture image for ${route}`)
      assert.equal(visible[0].priority, "high", `First photo needs high fetch priority: ${route}`)
      assert.equal(images.filter((image) => image.priority === "high").length, 1, `Only the first photo is high priority: ${route}`)
      assert(visible.every((image) => image.loading !== "lazy"), `Visible photo is lazy: ${route}`)
      assert(visible.every((image) => image.fit === "scale-down"), `Cut-out frame changed: ${route}`)
      assert(visible.every((image) => image.placeholder || image.sizes), `Responsive sizes missing: ${route}`)
      console.log(`${width} ${route}: first photo high priority, ${visible.length} visible eager photos, contained frames${visible.some((image) => image.placeholder) ? " (placeholder media)" : ""}`)
      if (route === "/us") {
        await page.getByTestId("product-title").first().locator("a").click()
        await page.getByTestId("product-modal").waitFor({ state: "visible" })
        const photo = page.locator('[data-testid="product-modal"] [data-pdp-image] img').first()
        await photo.waitFor()
        assert.equal(await photo.getAttribute("fetchpriority"), "high", "Cold product modal image is high priority")
        assert.equal(await photo.evaluate((image) => getComputedStyle(image).objectFit), "scale-down")
        await page.goBack()
        await page.getByTestId("product-modal").waitFor({ state: "hidden" })
      }

    } finally {
      await context.close()
    }
  }
} finally {
  await browser.close()
}
