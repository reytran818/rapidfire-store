import { expect, type Page } from "@playwright/test"

type Theme = "light" | "dark" | "no-preference" | null | undefined

/** The shop is light until the visitor picks dark in its menu. What the device prefers does not count, so a dark test picks it. */
export async function chooseTheme(page: Page, theme: Theme) {
  if (theme === "dark") await page.addInitScript(() => { try { localStorage.setItem("rf_theme", "dark") } catch { /* a frame without storage */ } })
}

export async function checkTheme(page: Page, theme: Theme) {
  expect(await page.evaluate(() => document.documentElement.dataset.theme ?? "light"), "the theme of the page").toBe(theme)
}

export async function checkTouchViewport(page: Page) {
  // iPhones zoom into a field whose text is smaller than 16 px. The shop uses smaller text from its desktop width on.
  const phone = page.viewportSize()!.width < 1024
  for (const input of await page.locator("input:not([type='hidden']):not([type='checkbox']):not([type='radio']), select, textarea").all()) {
    if (!(await input.isVisible())) continue
    await input.focus()
    if (phone) expect(await input.evaluate((node) => parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(16)
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    expect(await page.evaluate(() => visualViewport?.scale)).toBe(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await input.blur()
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
}

type Rect = {
  top: number
  bottom: number
  left: number
  right: number
}
type TabBarGeometry = {
  bar: Rect
  tabs: Rect[]
  viewport: Rect
  textFits: boolean
  contentPadding: number
}

const TABS = ["tab-shop", "tab-search", "tab-bag", "tab-account"]

export function assertTabBarGeometry({ bar, tabs, viewport, textFits, contentPadding }: TabBarGeometry) {
  expect(tabs).toHaveLength(TABS.length)
  for (const rect of [bar, ...tabs]) {
    expect(rect.top).toBeGreaterThanOrEqual(viewport.top)
    expect(rect.bottom).toBeLessThanOrEqual(viewport.bottom)
    expect(rect.left).toBeGreaterThanOrEqual(viewport.left)
    expect(rect.right).toBeLessThanOrEqual(viewport.right)
  }
  tabs.forEach((tab, index) => {
    expect(tab.top).toBeGreaterThanOrEqual(bar.top)
    expect(tab.bottom).toBeLessThanOrEqual(bar.bottom)
    expect(tab.right - tab.left).toBeGreaterThanOrEqual(44)
    expect(tab.bottom - tab.top).toBeGreaterThanOrEqual(44)
    // Half a pixel for the rounding of a quarter of the screen.
    if (index) expect(tab.left).toBeGreaterThanOrEqual(tabs[index - 1].right - 0.5)
  })
  expect(textFits).toBe(true)
  // The end of the page stays reachable above the bar.
  expect(contentPadding).toBeGreaterThanOrEqual(viewport.bottom - bar.top)
}

/** The bar at the bottom of a phone, with the cart and its count. */
export async function checkTabBar(page: Page) {
  for (const id of ["tab-bar", ...TABS]) {
    await expect(page.getByTestId(id)).toBeVisible()
  }
  const geometry = await page.evaluate((ids) => {
    const rect = (id: string) => {
      const box = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect()
      return { top: box.top, bottom: box.bottom, left: box.left, right: box.right }
    }
    const viewport = visualViewport
    const top = viewport?.offsetTop ?? 0
    const left = viewport?.offsetLeft ?? 0
    return {
      bar: rect("tab-bar"), tabs: ids.map(rect),
      viewport: { top, left, bottom: top + (viewport?.height ?? innerHeight), right: left + (viewport?.width ?? innerWidth) },
      // A word that is too long for its tab goes on in a second line, so it has more than one box.
      textFits: Array.from(document.querySelectorAll("[data-testid='tab-bar'] [data-tab-label]")).every((label) => {
        const text = document.createRange()
        text.selectNodeContents(label)
        return text.getClientRects().length <= label.textContent!.trim().split(/\s+/).length
      }),
      contentPadding: parseFloat(getComputedStyle(document.body).paddingBottom),
    }
  }, TABS)
  assertTabBarGeometry(geometry)
}

type LayoutState = {
  route: string
  ready: string
  open?: string
  cart?: "empty" | "populated"
  product?: string
}

export function layoutStates(product: string, confirmation: string): LayoutState[] {
  return [
    { route: "/us", ready: "menu-section-link" },
    { route: "/us/categories/flower", ready: "menu-section-link" },
    { route: product, ready: "product-container" },
    { route: "/us/account", ready: "login-page" },
    { route: "/us/about", ready: "site-header" },
    { route: "/us/help", ready: "site-header" },
    { route: "/us/cart", ready: "cart-container", cart: "empty" },
    { route: "/us/cart", ready: "cart-container", cart: "populated", product },
    { route: "/us/deals", open: "deal-toggle", ready: "deal-builder" },
    { route: confirmation, ready: "order-complete-container" },
    { route: "/us", open: "product-link", ready: "product-modal" },
    { route: "/us?search=1", ready: "search-input" },
    { route: "/us?address=1", ready: "delivery-input" },
  ]
}

function purchaseScope(page: Page, id: string) {
  const product = page.getByTestId(id)
  // On the page, the responsive purchase footer is a sibling of the body.
  // The modal wrapper already contains both the scrolling body and its footer.
  return id === "product-container" ? product.locator("..") : product
}

async function checkProductReady(page: Page, id: string) {
  const product = page.getByTestId(id)
  await expect(product.getByTestId("product-title").first()).toBeVisible()
  await expect(product.getByTestId("product-options")).toBeVisible()
  await expect(product.getByTestId("option-button").first()).toBeVisible()
  // An existing bag item replaces its add button with a quantity stepper.
  await expect(purchaseScope(page, id).locator('[data-testid="add-product-button"], [data-testid="stepper-quantity"]')
    .filter({ visible: true }).first()).toBeVisible()
}

async function populateCart(page: Page, route: string) {
  await page.goto(route, { waitUntil: "domcontentloaded" })
  await expect(page.getByTestId("product-container")).toBeVisible()
  await checkProductReady(page, "product-container")
  const product = page.getByTestId("product-container")
  const sizes = product.getByTestId("product-options").locator('[data-testid="option-button"]:not(:disabled)')
  await expect(sizes.first()).toBeVisible()
  await sizes.last().click()
  const purchase = purchaseScope(page, "product-container")
  const add = purchase.getByTestId("add-product-button").filter({ visible: true }).first()
  await expect(add).toBeEnabled()
  await add.click()
  await expect(purchase.getByTestId("stepper-quantity").filter({ visible: true }).first()).toHaveText("1")
  // Wait for the UI mutation to settle before navigating to the server-rendered cart.
  await expect(purchase.locator('[role="group"][aria-label^="Quantity of "]:not([aria-busy="true"])')
    .filter({ visible: true }).first()).toBeVisible()
}

export async function checkLayoutState(page: Page, state: ReturnType<typeof layoutStates>[number]) {
  if (state.cart === "populated") {
    if (!state.product) throw new Error("Populated cart checks require a catalog product route")
    await populateCart(page, state.product)
  }
  await page.goto(state.route, { waitUntil: "domcontentloaded" })
  await expect(page.getByTestId("nav-store-link")).toBeVisible()
  if (state.open) {
    const opener = page.getByTestId(state.open).first()
    // A product link that is tapped before its script is there opens the full page. What opens over the page is checked here.
    await expect.poll(() => opener.evaluate((node) => Object.keys(node).some((key) => key.startsWith("__reactProps$")))).toBe(true)
    await opener.click()
  }
  await expect(page.getByTestId(state.ready).first()).toBeVisible()
  if (state.ready === "product-container" || state.ready === "product-modal") {
    await checkProductReady(page, state.ready)
  }
  if (state.ready === "deal-builder") {
    const products = page.getByTestId("deal-builder").getByTestId("deal-products")
    await expect(products).toBeVisible()
    const row = products.getByTestId("deal-product").first()
    await expect(row).toBeVisible()
    await expect(row.getByTestId("stepper-increase")).toBeVisible()
  }
  if (state.cart) {
    const cart = page.getByTestId("cart-container")
    if (state.cart === "empty") {
      await expect(cart.getByTestId("empty-cart-message")).toBeVisible()
      await expect(cart.getByTestId("product-row")).toBeHidden()
      await expect(cart.getByTestId("cart-total")).toBeHidden()
    } else {
      await expect(cart.getByTestId("empty-cart-message")).toBeHidden()
      const row = cart.getByTestId("product-row").first()
      await expect(row).toBeVisible()
      const quantity = row.getByTestId("product-select-button").filter({ visible: true })
      const remove = row.getByRole("button", { name: /^Remove .+ from cart$/ }).filter({ visible: true })
      for (const control of [quantity, remove]) {
        await expect(control).toBeVisible()
        await expect(control).toBeEnabled()
      }
      for (const id of ["cart-subtotal", "cart-total", "checkout-button"]) {
        await expect(cart.getByTestId(id)).toBeVisible()
      }
      await expect(cart.getByTestId("cart-total")).toHaveAttribute("data-value", /^\d+(?:\.\d+)?$/)
      await expect(cart.getByTestId("checkout-button")).toHaveAttribute("href", /\/checkout$/)
    }
  }
  await checkTouchViewport(page)
  await checkAccessibility(page)
}

export async function checkAccessibility(page: Page) {
  await expect(page).toHaveTitle(/\S/)
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") })
  const violations = await page.evaluate(async () => {
    const { axe } = window as unknown as { axe: typeof import("axe-core") }
    const result = await axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    })
    return result.violations.map(({ id }) => id)
  })
  expect(violations).toEqual([])
}
