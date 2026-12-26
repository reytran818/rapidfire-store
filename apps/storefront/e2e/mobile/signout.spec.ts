import { expect, test, type Page } from "@playwright/test"
import fs from "node:fs"
import path from "node:path"
import { checkAccessibility, checkTabBar, checkTheme, checkTouchViewport, chooseTheme } from "./checks"
import { watchPage } from "../watch-page"

let scriptErrors: string[]
test.beforeEach(async ({ page, colorScheme }) => {
  scriptErrors = await watchPage(page)
  await chooseTheme(page, colorScheme)
})
test.afterEach(async ({ page, colorScheme }) => {
  expect(scriptErrors, "script errors on the page").toEqual([])
  await checkTheme(page, colorScheme)
})

async function addFromCatalog(page: Page, capture: string) {
  await page.goto("/us")
  await page.getByTestId("product-link").first().click()
  await expect(page.getByTestId("product-modal")).toBeVisible()
  const sizes = page.getByTestId("product-options").locator("[data-testid='option-button']:not(:disabled)")
  await expect(sizes.first()).toBeVisible()
  await sizes.last().click()
  await page.getByTestId("add-product-button").filter({ visible: true }).click()
  await expect(page.getByTestId("tab-bag-count")).toHaveAttribute("data-count", "1")
  await checkTouchViewport(page)
  await checkAccessibility(page)
  await page.getByTestId("product-modal-close").click()
  await expect(page.getByTestId("product-modal")).toBeHidden()
  await expect(page.getByTestId("tab-bag")).toHaveAttribute("aria-label", "Cart, 1 item")
  await checkTabBar(page)
  await checkAccessibility(page)
  await checkTouchViewport(page)
  const shots = path.join(process.env.LANE_OUT!, "shots")
  fs.mkdirSync(shots, { recursive: true })
  await page.screenshot({ path: path.join(shots, `${capture}.png`) })
  await page.getByTestId("tab-bag").click()
  const bag = page.getByTestId("bag-modal")
  await expect(bag).toBeVisible()
  await expect(bag.getByTestId("cart-item")).toHaveCount(1)
  await bag.getByTestId("apply-promo-button").click()
  await checkTouchViewport(page)
  await checkAccessibility(page)
  await expect(bag.getByTestId("cart-subtotal")).toBeVisible()
  await expect(bag.getByTestId("checkout-button")).toBeEnabled()
  await expect(bag.getByTestId("checkout-button")).toHaveAttribute("href", /\/checkout$/)
  await page.screenshot({ path: path.join(shots, `${capture}-cart.png`) })
}

test("sign out, reload and add a new bag still makes checkout ready", async ({ page }, info) => {
  // The caller supplies an isolated synthetic account and removes its data afterwards.
  const email = process.env.MOBILE_TEST_EMAIL
  const password = process.env.MOBILE_TEST_PASSWORD
  if (!email?.endsWith("@example.com") || !password) {
    throw new Error("An isolated example.com mobile test account is required")
  }
  await page.goto("/us/account")
  await page.getByTestId("age-gate-confirm").click()
  await page.getByTestId("email-input").fill(email)
  try {
    await page.getByTestId("password-input").fill(password)
  } catch {
    throw new Error("The test password field is unavailable")
  }
  await page.getByTestId("sign-in-button").click()
  await expect(page.getByTestId("login-page")).toBeHidden()
  await expect(page.getByTestId("logout-button").filter({ visible: true })).toBeVisible()
  await addFromCatalog(page, `${info.project.name}-before-signout`)
  await page.goto("/us/account")
  await page.getByTestId("logout-button").filter({ visible: true }).click()
  await expect(page.getByTestId("login-page")).toBeVisible()
  await page.reload()
  // The next person on this phone must not see the cart of the one who signed out.
  await expect(page.getByTestId("tab-bag")).toHaveAttribute("aria-label", "Cart, 0 items")
  await expect(page.getByTestId("tab-bag-count")).toBeHidden()
  await addFromCatalog(page, `${info.project.name}-after-signout`)
  await page.getByTestId("bag-modal").getByTestId("checkout-button").click()
  await expect(page).toHaveURL(/\/checkout$/)
  await expect(page.getByTestId("shipping-address-input")).toBeVisible()
  await checkTouchViewport(page)
  const address = {
    "shipping-first-name-input": "Mobile",
    "shipping-last-name-input": "Fixture",
    "shipping-address-input": "1 Test Street",
    "shipping-postal-code-input": "90001",
    "shipping-city-input": "Test City",
    "shipping-email-input": "mobile@example.com",
  }
  for (const [id, value] of Object.entries(address)) await page.getByTestId(id).fill(value)
  await page.getByTestId("shipping-country-select").selectOption("us")
  await page.getByTestId("shipping-province-input").selectOption("CA")
  await page.getByTestId("delivery-option-radio").filter({ hasText: "Standard Shipping" }).click()
  await page.getByTestId("age-attest-checkbox").focus()
  await expect(page.getByTestId("submit-order-button")).toBeInViewport()
  await checkTouchViewport(page)
  await checkAccessibility(page)
  // The 21+ tick has the focus and stays empty: nothing is attested, no provider is chosen and no order is placed.
})

test("the cart page marks its totals while a new quantity is being saved", async ({ page }, info) => {
  await page.goto("/us")
  await page.getByTestId("age-gate-confirm").click()
  await addFromCatalog(page, `${info.project.name}-before-quantity`)
  await page.goto("/us/cart")
  const cart = page.getByTestId("cart-container")
  const quantity = cart.getByTestId("product-select-button").filter({ visible: true })
  await expect(quantity).toHaveValue("1")
  const subtotal = cart.getByTestId("cart-subtotal")
  const before = Number(await subtotal.getAttribute("data-value"))
  expect(before).toBeGreaterThan(0)
  let held = false
  let release!: () => void
  const paused = new Promise<void>((resolve) => { release = resolve })
  await page.route("**/*", async (route) => {
    const request = route.request()
    if (request.method() === "POST" && request.headers()["next-action"] && request.postData()?.includes("\"quantity\":2")) {
      held = true
      await paused
    }
    await route.continue()
  })
  const updating = cart.getByTestId("cart-updating-region").filter({ has: page.getByTestId("cart-subtotal") })
  try {
    await quantity.selectOption("2")
    await expect.poll(() => held).toBe(true)
    await expect(quantity).toHaveValue("2")
    await expect(updating).toHaveAttribute("aria-busy", "true")
    await expect(updating.getByTestId("cart-updating-label")).toBeVisible()
    await checkTabBar(page)
    await checkTouchViewport(page)
    await checkAccessibility(page)
    await page.screenshot({ path: path.join(process.env.LANE_OUT!, "shots", `${info.project.name}-pending-quantity.png`) })
  } finally {
    release()
  }
  await expect(updating).not.toHaveAttribute("aria-busy", "true")
  await expect(updating.getByTestId("cart-updating-label")).toBeHidden()
  await expect(quantity).toHaveValue("2")
  expect(Number(await subtotal.getAttribute("data-value"))).toBeGreaterThan(before)
  await page.unroute("**/*")
})
