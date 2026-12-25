import { expect, test, type Page } from "@playwright/test"
import fs from "node:fs"
import path from "node:path"
import { checkAccessibility, checkCompactCart, checkTouchViewport } from "./checks"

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
  await expect(page.getByTestId("mobile-checkout-total")).toBeVisible()
  await checkCompactCart(page)
  await checkAccessibility(page)
  await checkTouchViewport(page)
  const shots = path.join(process.env.LANE_OUT!, "shots")
  fs.mkdirSync(shots, { recursive: true })
  await page.screenshot({ path: path.join(shots, `${capture}.png`) })
  await page.getByTestId("mobile-checkout-bar").click()
  await expect(page.getByTestId("mobile-checkout-bar")).toBeHidden()
  await page.getByTestId("apply-promo-button").click()
  await checkTouchViewport(page)
  await checkAccessibility(page)
  await expect(page.getByTestId("checkout-button")).toBeEnabled()
  await expect(page.getByTestId("checkout-button")).toHaveAttribute("href", /\/checkout\?step=/)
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
  await expect(page.getByTestId("mobile-checkout-bar")).toBeHidden()
  await addFromCatalog(page, `${info.project.name}-after-signout`)
  await page.getByTestId("checkout-button").click()
  await expect(page).toHaveURL(/\/checkout\?step=address/)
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
  await page.getByTestId("submit-address-button").click()
  await page.getByTestId("delivery-option-radio").filter({ hasText: "Standard Shipping" }).click()
  await checkTouchViewport(page)
  await page.getByTestId("submit-delivery-option-button").click()
  await expect(page.getByTestId("age-dob-input")).toBeVisible()
  await checkTouchViewport(page)
  await checkAccessibility(page)
  // Focus the DOB control without attesting, selecting a provider or placing an order.
})

test("the mini-cart stays readable while an existing quantity is updating", async ({ page }, info) => {
  await page.goto("/us")
  await page.getByTestId("age-gate-confirm").click()
  await addFromCatalog(page, `${info.project.name}-before-quantity`)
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
  try {
    await page.getByTestId("bag-modal").getByTestId("stepper-increase").first().click()
    await expect.poll(() => held).toBe(true)
    await page.getByTestId("bag-modal").getByTestId("overlay-close").click()
    await expect(page.getByTestId("mobile-checkout-bar")).toHaveAttribute("aria-busy", "true")
    await expect(page.getByTestId("mobile-checkout-total")).toBeHidden()
    await checkCompactCart(page)
    await checkTouchViewport(page)
    await checkAccessibility(page)
    await page.screenshot({ path: path.join(process.env.LANE_OUT!, "shots", `${info.project.name}-pending-quantity.png`) })
  } finally {
    release()
    await expect(page.getByTestId("mobile-checkout-total")).toBeVisible()
    await page.unroute("**/*")
  }
})
