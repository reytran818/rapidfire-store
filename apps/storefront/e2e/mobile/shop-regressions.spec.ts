import { expect, test, type Page } from "@playwright/test"

// These checks use the catalog copy. They never submit an order.
const enlarge = async (page: Page) => {
  await page.addStyleTag({ content: "html { font-size: 32px !important }" })
}
const enter = async (page: Page, path: string) => {
  await page.goto("/us/" + path)
  await page.getByTestId("age-gate-confirm").click()
}

test("no speculative page behind the gate or full product page for a sheet", async ({ page }) => {
  const routes: string[] = []
  const products: string[] = []
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname
    if (request.headers()["next-router-prefetch"]) routes.push(path)
    if (/^\/(us\/products|api\/product-detail)\//.test(path)) products.push(path)
  })
  await page.goto("/us/store")
  await page.waitForTimeout(3500)
  expect(routes).toEqual([])
  await page.getByTestId("age-gate-confirm").click()
  const link = page.getByTestId("product-link").first()
  const handle = (await link.getAttribute("href"))!.split("/").pop()
  const detail = "/api/product-detail/" + handle
  await link.scrollIntoViewIfNeeded()
  expect(products).toEqual([])
  await page.evaluate(() => { performance.mark("first-tap") })
  await link.tap()
  const modal = page.getByTestId("product-modal")
  await expect(modal).toBeVisible()
  await expect(modal.getByTestId("product-container")).toBeVisible()
  const url = new URL(page.url())
  expect(url.pathname).toBe("/us/store")
  expect(url.searchParams.get("product")).toBe(handle)
  expect(products).toEqual([detail])
  const delay = await page.evaluate((path) => {
    const request = performance.getEntriesByType("resource").find((entry) => new URL(entry.name).pathname === path)!
    return request.startTime - performance.getEntriesByName("first-tap")[0].startTime
  }, detail)
  expect(delay).toBeGreaterThanOrEqual(0)
  expect(delay).toBeLessThan(2000)
})

test("entry starts at the question and both choices fit sideways", async ({ page }) => {
  await page.setViewportSize({ width: 812, height: 375 })
  await page.goto("/us/store")
  await expect(page.getByTestId("age-gate-leave")).toBeInViewport({ ratio: 1 })
  await page.setViewportSize({ width: 320, height: 640 })
  await enlarge(page)
  await expect(page.locator("#age-gate-title")).toBeInViewport()
  const confirm = page.getByTestId("age-gate-confirm")
  expect(await confirm.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await confirm.focus()
  await page.keyboard.press("Tab")
  await expect(page.getByTestId("age-gate-leave")).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(confirm).toBeFocused()
})

test("a large query and product names have room to read", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 })
  await enter(page, "store")
  await enlarge(page)
  const address = page.locator(".rf-phone-address")
  expect(await address.evaluate((el) => {
    const box = el.getBoundingClientRect()
    const pin = el.querySelector("svg")!.getBoundingClientRect()
    return box.width >= 44 && pin.left >= box.left && pin.right <= box.right
  })).toBe(true)
  const input = page.getByTestId("catalog-search")
  await input.fill("alien")
  await expect.poll(() => input.evaluate((el) => el.getBoundingClientRect().width - parseFloat(getComputedStyle(el).paddingLeft) - parseFloat(getComputedStyle(el).paddingRight))).toBeGreaterThan(95)
  await input.clear()
  await page.getByTestId("catalog-search-submit").click()
  const cards = page.getByTestId("products-list")
  expect(await cards.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" "))).toHaveLength(1)
  expect(await cards.getByTestId("product-title").first().locator("span").evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true)
})

test("both bundle variations leave space for the product description", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 })
  await enter(page, "deals")
  await enlarge(page)
  await page.getByTestId("deal-toggle").first().click()
  await expect(page.getByTestId("deal-variation")).toHaveCount(2)
  for (const choice of await page.getByTestId("deal-variation").all()) {
    await choice.click()
    const product = page.getByTestId("deal-product").first()
    await expect(product).toBeVisible()
    expect(await product.evaluate((el) => el.children[1].clientWidth)).toBeGreaterThan(160)
  }
})

test("filter tabs and the final action stay reachable after rotation", async ({ page }) => {
  await enter(page, "store")
  await enlarge(page)
  await page.getByTestId("open-filters").click()
  await page.setViewportSize({ width: 812, height: 375 })
  await expect(page.getByTestId("filter-sheet")).toHaveCSS("overflow-y", "auto", { timeout: 2000 })
  await page.getByRole("tab", { name: "Sort" }).click()
  await page.getByTestId("filter-sheet").getByRole("radio").last().check()
  await page.getByTestId("sheet-done").click({ timeout: 5000 })
  await expect(page.getByTestId("filter-sheet")).toBeHidden()
})

test("a new filter replaces the count in place", async ({ page }) => {
  await enter(page, "store")
  const secondary = page.getByTestId("results").getByText(/^\d+ of \d+$/)
  await expect(secondary).toBeVisible()
  await page.getByTestId("open-filters").click()
  let resume!: () => void
  const pending = new Promise<void>((resolve) => { resume = resolve })
  await page.route("**/api/catalog?*", async (route) => {
    await pending
    await route.continue()
  })
  await page.getByTestId("filter-sheet").getByText("In stock", { exact: true }).click()
  const done = page.getByTestId("sheet-done")
  await expect(done).toHaveText("Done", { timeout: 3000 })
  await done.click()
  const count = page.getByTestId("result-count")
  const grid = page.getByTestId("products-list")
  let top: number
  try {
    await expect(count).toContainText("Updating")
    await expect(secondary).toBeHidden()
    top = await grid.evaluate((el) => (el as HTMLElement).offsetTop)
  } finally {
    resume()
  }
  await expect(count).toContainText("Showing")
  await expect(secondary).toBeVisible()
  expect(await grid.evaluate((el) => (el as HTMLElement).offsetTop)).toBe(top)
})

test("Back respects the brand wall, forward, and a direct visit", async ({ page }) => {
  await enter(page, "brands")
  await expect(page.locator("html")).toHaveAttribute("data-age-gate", "ok")
  await page.locator('a[href*="/brands/alien-labs"]').first().click()
  await expect(page).toHaveURL(/\/brands\/alien-labs/, { timeout: 20000 })
  await page.getByTestId("nav-back-button").click()
  await expect(page).toHaveURL(/\/us\/brands$/)
  await page.goForward()
  await expect(page).toHaveURL(/\/brands\/alien-labs/)
  await page.goBack()
  await expect(page).toHaveURL(/\/us\/brands$/)
})

test("Back keeps the brands index after an inline filter without the Navigation API", async ({ page }) => {
  await page.addInitScript(() => Reflect.deleteProperty(window, "navigation"))
  await page.setViewportSize({ width: 1440, height: 900 })
  await enter(page, "brands")
  expect(await page.evaluate(() => ["navigation" in window, document.referrer])).toEqual([false, ""])
  await page.locator('a[href*="/brands/alien-labs"]').first().click()
  await expect(page).toHaveURL(/\/brands\/alien-labs$/)
  await page.locator("summary").filter({ hasText: "Availability" }).click()
  await page.getByTestId("filter-in-stock").locator("..").click()
  await expect(page.getByTestId("filter-in-stock")).toBeChecked()
  await page.getByTestId("nav-back-button").click()
  await expect(page).toHaveURL(/\/us\/brands$/)
})

test("a direct visit falls back to the shop home", async ({ page }) => {
  await enter(page, "store")
  await page.getByTestId("nav-back-button").click()
  await expect(page).toHaveURL(/\/us\/?$/)
})

test("search states the starting price and the sheet names the popular size", async ({ page }) => {
  await enter(page, "search?q=alien")
  const choose = page.getByRole("button", { name: /^From \$30(?:\.00)?, choose size for Alien OG$/i }).first()
  await expect(choose).toContainText("From $30")
  await choose.click()
  const add = page.locator(".rf-product-sticky").getByTestId("add-product-button")
  await expect(add).toContainText(/(28\s*g|oz).*\$90/i)
  const selected = page.locator('[data-testid="option-button"][aria-pressed="true"]')
  await expect(selected).toContainText(/popular/i)
  await add.click()
  await expect(page.locator(".rf-product-sticky").getByTestId("stepper-quantity")).toHaveText("1")
})

test("search prices fit beside the plus at normal and double text size", async ({ page }) => {
  const prices = [444, 9.99, 89.99, 1299.99, 12999.99]
  await page.setViewportSize({ width: 375, height: 812 })
  await enter(page, "store")
  await page.route("**/store/smart-search?*", async (route) => {
    const response = await route.fetch()
    const data = await response.json()
    data.hits = [...prices, ...prices].map((amount, index) => ({
      ...data.hits[0], id: `range-${index}`, in_stock: true, price_from: amount, price_to: index < prices.length ? amount + 10 : amount,
    }))
    data.total = data.hits.length
    await route.fulfill({ response, json: data })
  })
  await page.getByTestId("tab-search").click()
  await page.getByTestId("search-input").fill("alien")
  const grid = page.getByTestId("search-results").locator("ul:has(.rf-search-hit)")
  const buttons = grid.getByRole("button", { name: /^(From )?\$/ })
  const amounts = ["$444", "$9.99", "$89.99", "$1,299.99", "$12,999.99"]
  await expect(buttons).toHaveText([...amounts.map((amount) => `From ${amount}`), ...amounts])
  await page.evaluate(() => document.fonts.ready)
  for (const width of [320, 324, 360, 375, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 812 })
    let normal = 0
    for (const size of [16, 32]) {
      await page.evaluate((px) => document.documentElement.style.setProperty("font-size", `${px}px`, "important"), size)
      const columns = await grid.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length)
      if (size === 16) normal = columns
      else expect(columns, `columns at ${width}px`).toBeLessThan(normal)
      const overflow = await buttons.evaluateAll((elements) => elements.filter((el) => {
        const label = el.querySelector("span")!
        const icon = el.querySelector("svg")!.getBoundingClientRect()
        const range = document.createRange()
        range.selectNodeContents(label.lastChild!)
        const text = range.getBoundingClientRect()
        const prefix = label.querySelector("span")?.getBoundingClientRect()
        const font = parseFloat(getComputedStyle(label).fontSize)
        const previous = label.cloneNode(false) as HTMLElement
        previous.style.fontSize = "min(1em, (100cqi - 3.5rem) / 3.75)"
        previous.style.position = "absolute"
        el.append(previous)
        const enlarged = prefix && font > parseFloat(getComputedStyle(previous).fontSize)
        previous.remove()
        return enlarged || font < 11 || !text.width || range.getClientRects().length !== 1 ||
          (prefix && (prefix.bottom <= text.top || prefix.top >= text.bottom)) ||
          text.right > icon.left || label.scrollWidth > label.clientWidth ||
          icon.right > el.getBoundingClientRect().right
      }).map((el) => el.textContent))
      expect(overflow, `prices at ${width}px with ${size}px text`).toEqual([])
    }
  }
})

test("search names changed filters without exposing internal keys", async ({ page }) => {
  await enter(page, "store")
  await page.route("**/store/smart-search?*", async (route) => {
    const response = await route.fetch()
    const data = await response.json()
    data.relaxed = ["in_stock", "product_types", "strain_types", "price", "future_key"]
    await route.fulfill({ response, json: data })
  })
  await page.getByTestId("tab-search").click()
  await page.getByTestId("search-input").fill("alien")
  const note = page.getByTestId("search-relaxed")
  await expect(note).toContainText("In stock, Product type, Strain type, Price")
  await expect(note).not.toContainText("_")
})

test("search keeps full contrast during a delayed update", async ({ page }) => {
  await enter(page, "store")
  await page.getByTestId("tab-search").click()
  const input = page.getByTestId("search-input")
  await input.fill("alien under $100")
  const results = page.getByTestId("search-results")
  await expect(results).toBeVisible()
  const chips = results.getByTestId("search-chip")
  await expect(chips.first()).toBeVisible()
  let resume!: () => void
  const pending = new Promise<void>((resolve) => { resume = resolve })
  await page.route("**/store/smart-search?*", async (route) => {
    await pending
    await route.continue()
  })
  const count = page.getByTestId("search-count")
  try {
    const started = page.waitForRequest("**/store/smart-search?*")
    await input.fill("gummies")
    await started
    await expect(results).toHaveAttribute("aria-busy", "true")
    await expect(results).toHaveCSS("opacity", "1", { timeout: 1500 })
    await expect(count).toContainText(/Searching.*gummies/)
    await expect(chips).toHaveCount(0)
  } finally {
    resume()
  }
  await expect(count).toContainText(/results? for "gummies"/)
  await expect(input).toHaveValue("gummies")
})

test("cart actions and each size control fit with large text", async ({ page }) => {
  await enter(page, "products/aa-alien-og")
  for (const grams of [7, 14]) {
    await page.getByTestId("option-button").filter({ hasText: new RegExp("^" + grams + "\\s*g", "i") }).first().click()
    const bar = page.locator(".rf-product-sticky")
    await bar.getByTestId("add-product-button").click()
    await expect(bar.getByTestId("stepper-quantity")).toHaveText("1")
  }
  await page.getByTestId("tab-bag").click()
  const drawer = page.getByTestId("bag-modal")
  await page.setViewportSize({ width: 320, height: 700 })
  await enlarge(page)
  for (const open of [false, true]) {
    if (open) await page.getByTestId("apply-promo-button").click()
    const checkout = drawer.getByTestId("checkout-button")
    await expect(checkout).toBeInViewport({ ratio: 1 })
    expect(await checkout.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
  for (const grams of [7, 14]) {
    await expect(drawer.getByRole("button", { name: new RegExp("Increase quantity of Alien OG.*" + grams + " g") })).toBeVisible()
  }
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto("/us/cart")
  await enlarge(page)
  const width = () => page.evaluate(() => document.documentElement.scrollWidth)
  expect(await width()).toBeLessThanOrEqual(375)
  await expect(page.getByTestId("cart-shipping")).toBeVisible()
  await expect(page.getByTestId("nav-menu-button")).toBeInViewport({ ratio: 1 })
  expect(await width()).toBeLessThanOrEqual(375)
})
