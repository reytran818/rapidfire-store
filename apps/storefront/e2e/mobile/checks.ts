import { expect, type Page } from "@playwright/test"

export async function checkTouchViewport(page: Page) {
  for (const input of await page.locator("input:not([type='hidden']):not([type='checkbox']):not([type='radio']), select, textarea").all()) {
    if (!(await input.isVisible())) continue
    await input.focus()
    expect(await input.evaluate((node) => parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(16)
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
type CompactCartGeometry = {
  bar: Rect
  tabs: Rect
  account: Rect
  viewport: Rect
  textFits: boolean
  contentPadding: number
}

export function assertCompactCartGeometry(geometry: CompactCartGeometry) {
  const { bar, tabs, account, viewport } = geometry
  for (const rect of [bar, tabs, account]) {
    expect(rect.top).toBeGreaterThanOrEqual(viewport.top)
    expect(rect.bottom).toBeLessThanOrEqual(viewport.bottom)
    expect(rect.bottom).toBeGreaterThan(rect.top)
    expect(rect.left).toBeGreaterThanOrEqual(viewport.left)
    expect(rect.right).toBeLessThanOrEqual(viewport.right)
  }
  expect(bar.bottom).toBeLessThanOrEqual(tabs.top)
  expect(bar.bottom).toBeLessThanOrEqual(account.top)
  expect(account.top).toBeGreaterThanOrEqual(tabs.top)
  expect(account.bottom).toBeLessThanOrEqual(tabs.bottom)
  expect(bar.left).toBeGreaterThanOrEqual(viewport.left + 8)
  expect(bar.right).toBeLessThanOrEqual(viewport.right - 8)
  expect(bar.bottom - bar.top).toBeGreaterThanOrEqual(52)
  expect(bar.bottom - bar.top).toBeLessThanOrEqual(56)
  expect(account.right - account.left).toBeGreaterThanOrEqual(44)
  expect(account.bottom - account.top).toBeGreaterThanOrEqual(44)
  expect(geometry.textFits).toBe(true)
  expect(geometry.contentPadding).toBeGreaterThanOrEqual(viewport.bottom - bar.top)
}

export async function checkCompactCart(page: Page) {
  for (const id of ["mobile-checkout-bar", "tab-bar", "tab-account"]) {
    await expect(page.getByTestId(id)).toBeVisible()
  }
  const geometry = await page.evaluate(() => {
    const rect = (id: string) => {
      const box = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect()
      return { top: box.top, bottom: box.bottom, left: box.left, right: box.right }
    }
    const viewport = visualViewport
    const top = viewport?.offsetTop ?? 0
    const left = viewport?.offsetLeft ?? 0
    return {
      bar: rect("mobile-checkout-bar"), tabs: rect("tab-bar"), account: rect("tab-account"),
      viewport: { top, left, bottom: top + (viewport?.height ?? innerHeight), right: left + (viewport?.width ?? innerWidth) },
      textFits: Array.from(document.querySelectorAll("[data-testid='mobile-checkout-bar'] span"))
        .every((span) => span.scrollWidth <= span.clientWidth),
      contentPadding: parseFloat(getComputedStyle(document.body).paddingBottom),
    }
  })
  assertCompactCartGeometry(geometry)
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
  if (state.open) await page.getByTestId(state.open).first().click()
  await expect(page.getByTestId(state.ready).first()).toBeVisible()
  if (state.ready === "product-container" || state.ready === "product-modal") {
    await checkProductReady(page, state.ready)
  }
  if (state.ready === "deal-builder") {
    const products = page.getByTestId("deal-builder").getByTestId("deal-products")
    await expect(products).toBeVisible()
    const row = products.getByTestId("deal-product").first()
    await expect(row).toBeVisible()
    await expect(row.getByTestId("deal-product-add")).toBeVisible()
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
      const remove = row.getByRole("button", { name: /^Remove .+ from bag$/ }).filter({ visible: true })
      for (const control of [quantity, remove]) {
        await expect(control).toBeVisible()
        await expect(control).toBeEnabled()
      }
      for (const id of ["cart-subtotal", "cart-total", "checkout-button"]) {
        await expect(cart.getByTestId(id)).toBeVisible()
      }
      await expect(cart.getByTestId("cart-total")).toHaveAttribute("data-value", /^\d+(?:\.\d+)?$/)
      await expect(cart.getByTestId("checkout-button")).toHaveAttribute("href", /\/checkout\?step=/)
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
