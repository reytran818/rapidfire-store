import { expect, test, type Locator, type Page } from "@playwright/test"

// The "Add to home screen" card lay over the cart's Checkout button, and behind the product page's Add to cart bar where
// nobody could close it. Toasts and the privacy notice float by the same rule (`.rf-shell-notice`), so the card stands for all three.

/** The card shows from the second visit: by itself on iPhones, elsewhere once the browser offers the install. */
async function openCard(page: Page) {
  const card = page.getByTestId("install-prompt")
  await expect(async () => {
    await page.evaluate(() => {
      window.dispatchEvent(Object.assign(new Event("beforeinstallprompt"), {
        prompt: async () => {}, userChoice: Promise.resolve({ outcome: "dismissed" }),
      }))
    })
    await expect(card).toBeVisible({ timeout: 5_000 })
  }).toPass({ timeout: 60_000 })
  return card
}

/** A tap before the page's script is there does nothing. */
const awake = (target: Locator) => expect.poll(() => target.evaluate((node) => Object.keys(node).some((key) => key.startsWith("__reactProps$")))).toBe(true)

/** A finger in the middle of the element hits the element. (Not a trial click: that one really closed the card.) */
const reachable = (target: Locator) => target.evaluate((node) => {
  const box = node.getBoundingClientRect()
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
  return !!hit && node.contains(hit)
})

async function expectAbove(card: Locator, bar: Locator, button = card.getByTestId("install-dismiss")) {
  await expect(bar).toBeVisible()
  await expect.poll(async () => {
    const [notice, dock] = await Promise.all([card.boundingBox(), bar.boundingBox()])
    // No box: the page is still loading that part.
    return notice && dock ? dock.y - (notice.y + notice.height) : NaN
  }, { timeout: 30_000 }).toBeGreaterThanOrEqual(0)
  expect(await reachable(button)).toBe(true)
}

/**
 * Opens the first product in its sheet and puts some of its sizes in the cart, one of each. Taps, no clicks: the development
 * shop swaps the page's stylesheet after every change of the cart. In WebKit the page jumps for a moment then, and the two
 * halves of a click land on different buttons.
 */
async function addSizes(page: Page, count: number) {
  const tile = page.getByTestId("product-link").first()
  await awake(tile)
  await tile.tap()
  const sheet = page.getByTestId("product-modal")
  const bar = sheet.locator(".rf-product-sticky")
  for (let size = 0; size < count; size++) {
    await sheet.locator('[data-testid="option-button"]:not(:disabled)').nth(size).tap()
    await bar.getByTestId("add-product-button").tap()
    await expect(bar.getByTestId("stepper-quantity")).toHaveText("1")
    await expect(bar.locator('[role="group"]:not([aria-busy="true"])').first()).toBeVisible()
  }
  return { sheet, bar }
}

test.beforeEach(async ({ page, colorScheme }) => {
  await page.addInitScript((dark) => {
    localStorage.setItem("rf:visits", "2")
    // The shop is light until a visitor picks dark in its menu.
    if (dark) localStorage.setItem("rf_theme", "dark")
  }, colorScheme === "dark")
  await page.goto("/us")
  await page.getByTestId("age-gate-confirm").click()
})

test("the install card leaves Add to cart and Checkout free", async ({ page }) => {
  const product = await page.getByTestId("product-link").first().getAttribute("href")
  await page.goto(product!)
  await page.locator('[data-testid="option-button"]:not(:disabled)').last().click()
  // Past the last line about the product the bar goes back into the page, and scrolls away with it.
  await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }))
  const productBar = page.locator(".rf-product-footer")
  const add = productBar.getByTestId("add-product-button")
  await expectAbove(await openCard(page), productBar)
  await add.click({ timeout: 10_000 })
  await expect(productBar.getByTestId("stepper-quantity")).toHaveText("1")
  await expect(productBar.locator('[role="group"]:not([aria-busy="true"])').first()).toBeVisible()

  await page.goto("/us/cart")
  const checkout = page.getByTestId("checkout-button")
  await expectAbove(await openCard(page), page.locator(".rf-cart-checkout-dock"))
  expect(await reachable(checkout)).toBe(true)

  // Tablets have no tab bar, but the same Checkout bar.
  await page.setViewportSize({ width: 820, height: 1180 })
  await expectAbove(page.getByTestId("install-prompt"), page.locator(".rf-cart-checkout-dock"))
  expect(await reachable(checkout)).toBe(true)
})

test("the install card leaves the bundle receipt free", async ({ page }) => {
  await page.goto("/us/deals")
  const toggle = page.getByTestId("deal-toggle").first()
  await awake(toggle)
  await toggle.click()
  await expect(page.getByTestId("deal-builder").first()).toBeVisible()
  await expectAbove(await openCard(page), page.locator(".rf-deal-v2-receipt[data-dock-visible]").first())
})

// The message lay on the buttons of the open sheet and was not part of it: a tap on "Undo" added the product again, or closed the cart.
test("Undo works in the product sheet and in the cart, above their buttons", async ({ page }) => {
  const message = page.getByTestId("toast")
  const undo = message.getByTestId("toast-action")

  // Two sizes: the cart closes when its only line is taken out.
  const { sheet, bar } = await addSizes(page, 2)
  await bar.getByTestId("stepper-decrease").tap()
  await expectAbove(message, bar, undo)
  expect(await reachable(bar.getByTestId("add-product-button"))).toBe(true)
  await undo.tap()
  await expect(bar.getByTestId("stepper-quantity")).toHaveText("1")
  await expect(message).toHaveCount(0)

  await sheet.getByTestId("product-modal-close").first().tap()
  await page.getByTestId("tab-bag").tap()
  const cart = page.getByTestId("bag-modal")
  const lines = cart.getByTestId("cart-item")
  await expect(lines).toHaveCount(2)
  await cart.getByTestId("stepper-decrease").first().tap()
  await expectAbove(message, cart.locator(".rf-cart-footer"), undo)
  expect(await reachable(cart.getByTestId("checkout-button"))).toBe(true)
  await undo.tap()
  await expect(lines).toHaveCount(2)
  await expect(cart).toBeVisible()
})

test("the cart page ends above its Checkout bar", async ({ page }) => {
  await addSizes(page, 1)
  await page.goto("/us/cart")
  const lastLine = page.locator("footer").getByText(/^©/)
  for (const width of [page.viewportSize()!.width, 820]) {
    await page.setViewportSize({ width, height: page.viewportSize()!.height })
    await expect(page.locator(".rf-cart-checkout-dock")).toBeVisible()
    // Again and again: a part that arrives late makes the page longer.
    await expect.poll(async () => {
      await page.evaluate(() => scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }))
      return reachable(lastLine)
    }, { timeout: 30_000 }).toBe(true)
    await expectAbove(lastLine, page.locator(".rf-cart-checkout-dock"), lastLine)
  }
})
