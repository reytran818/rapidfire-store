import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"

// Playwright and its WebKit runtime may live in the lane's scratch directory.
assert(process.env.LANE_PLAYWRIGHT, "A Playwright module path is required")
assert(process.env.LANE_OUT, "A lane output directory is required")
assert(process.env.LANE_TEST_CART_ID, "A populated anonymous lane cart is required")
const port = Number(process.env.LANE_STOREFRONT_PORT)
assert(port >= 12000 && port <= 12999, "A lane storefront port is required")
const require = createRequire(import.meta.url)
const { webkit } = require(process.env.LANE_PLAYWRIGHT)
const axe = fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8")
const shots = path.join(process.env.LANE_OUT, "shots")
fs.mkdirSync(shots, { recursive: true })
const browser = await webkit.launch({ headless: true })
try {
  const context = await browser.newContext({ reducedMotion: "reduce", hasTouch: true, serviceWorkers: "block" })
  await context.addCookies([{
    name: "_medusa_cart_id",
    value: process.env.LANE_TEST_CART_ID,
    url: `http://127.0.0.1:${port}`,
    httpOnly: true,
    sameSite: "Lax",
  }])
  const page = await context.newPage()
  const errors = []
  let stage = "startup"
  let injectedFailure = false
  await page.route("**/*", async (route) => {
    const request = route.request()
    if (!injectedFailure && request.method() === "POST" && request.postData()?.includes(process.env.LANE_TEST_CART_ID)) {
      // An unavailable repairing-writer response must leave the page usable through reconciliation.
      injectedFailure = true
      await route.fulfill({ status: 503, contentType: "text/plain", body: "Unknown outcome" })
    } else await route.continue()
  })
  page.on("pageerror", (error) => errors.push({ stage, message: error.message, stack: error.stack }))
  for (const width of [375, 1440]) for (const theme of ["light", "dark"]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 900 })
    await page.emulateMedia({ colorScheme: theme })
    for (const [name, route] of [["shop", "/us"], ["bag", "/us?bag=1"]]) {
      stage = `${name}-${width}-${theme}`
      await page.goto(`http://127.0.0.1:${port}${route}`, { waitUntil: "domcontentloaded" })
      await page.locator("[data-testid=tab-shop]").waitFor({ state: "attached" })
      const age = page.getByRole("button", { name: "I am 21 or older", exact: true })
      if (await age.isVisible()) await age.click()
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value
        document.documentElement.classList.toggle("dark", value === "dark")
      }, theme)
      await page.waitForTimeout(600)
      if (name === "bag") {
        await page.locator("[data-testid=bag-modal]").waitFor({ state: "visible" })
        assert(await page.locator("[data-testid=cart-item]").count() > 0)
        assert.equal(await page.locator("[data-testid=mobile-checkout-bar]").count(), 0)
      } else if (width === 375) {
        await page.locator("[data-testid=mobile-checkout-bar]").waitFor({ state: "visible" })
        const shop = page.locator("[data-testid=tab-shop]")
        await shop.tap()
        await page.waitForTimeout(600)
        const box = await shop.boundingBox()
        assert(box && box.width >= 44 && box.height >= 44, "Shop remains a usable tap target")
        assert.match(await shop.evaluate((node) => getComputedStyle(node).webkitTapHighlightColor), /(?:rgba\(0, 0, 0, 0\)|transparent)/)
      }
      const indicators = await page.evaluate(() => [...document.querySelectorAll("nextjs-portal")]
        .flatMap((portal) => [...(portal.shadowRoot?.querySelectorAll("button") ?? [])])
        .filter((button) => button.getBoundingClientRect().width && button.getBoundingClientRect().height).length)
      assert.equal(indicators, 0, "The development circle cannot cover Shop")
      await page.addScriptTag({ content: axe })
      const violations = await page.evaluate(async () => (await axe.run(document, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      })).violations.map((violation) => violation.id))
      assert.deepEqual(violations, [])
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await page.screenshot({ path: path.join(shots, `webkit-${name}-${width}-${theme}.png`) })
      assert.deepEqual(errors, [], "Hydration and runtime errors must be absent")
      console.log(JSON.stringify({ name, width, theme, violations, indicators }))
    }
  }
  assert(injectedFailure, "The lost repairing-writer response must be exercised")
  assert.deepEqual(errors, [], "Hydration and runtime errors must be absent")
  await context.close()
} finally {
  await browser.close()
}
