import { test as base, expect, type APIRequestContext, type Page } from "@playwright/test"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { Bridge } from "./bridge-client.cjs"
import { allowedDestination, backendUrl, cents, safeRequest, expectedCheckout } from "./safety.cjs"
import { watchPage } from "./watch-page"
import { restoreAll, closeAndCleanup } from "./cleanup.cjs"

type Row = Record<string, any>
type CheckoutTerms = {
  itemSubtotalCents: number
  shippingCents: number
  discountCents?: number
  storeCreditCents?: number
  cryptoDiscountBps?: number
  cashAppFeeBps?: number
}
type ShippingTerms = Omit<CheckoutTerms, "shippingCents"> & { firstOrderFreeShipping?: boolean }
type Harness = {
  bridge: any
  api: APIRequestContext
  seed: Row
  adminToken: string
}

export class CheckoutLane {
  email = `checkout-${randomUUID()}@example.com`
  expectedCents: number | null = null
  expected: ReturnType<typeof expectedCheckout> | null = null
  private expectedTaxCents = 0
  private expectedShippingCents = 0
  private restorations: Array<() => Promise<unknown>> = []

  constructor(readonly page: Page, readonly harness: Harness) {}

  async api(route: string, method = "GET", data?: unknown, admin = false, token?: string): Promise<Row> {
    if (!route.startsWith(admin ? "/admin/" : "/store/") && !route.startsWith("/auth/")) {
      throw new Error("E2E refuses an unexpected API route")
    }
    const response = await safeRequest(() => this.harness.api.fetch(`${backendUrl}${route}`, {
      // The server may close a kept connection just as it is used again. A read is then sent once more, a write never.
      method, data, maxRedirects: 0, maxRetries: method === "GET" ? 2 : 0,
      headers: { ...(admin ? { authorization: `Bearer ${this.harness.adminToken}` } : token ? { authorization: `Bearer ${token}` } : {}) },
    }))
    if (!response.ok()) throw new Error(`E2E API refused ${method} ${route.split("?")[0]} (${response.status()})`)
    return response.json()
  }

  async settings(route: string, patch: Row) {
    const current = (await this.api(route, "GET", undefined, true)).settings
    const restore = Object.fromEntries(Object.keys(patch).map((key) => [key, current[key]]))
    // Register before the mutation so an HTTP failure still has a restoration attempt.
    this.restorations.push(() => this.api(route, "POST", restore, true))
    await this.api(route, "POST", patch, true)
  }

  async enableProviders() {
    const { regionId, providers } = this.harness.seed
    this.restorations.push(() => this.api(`/admin/regions/${regionId}`, "POST", { payment_providers: providers }, true))
    await this.api(`/admin/regions/${regionId}`, "POST", {
      payment_providers: Array.from(new Set([...providers, "pp_system_default", "pp_crypto_default", "pp_cashapp_default"])),
    }, true)
  }

  async activateDeal() {
    const id = this.harness.seed.dealId
    this.restorations.push(() => this.api(`/admin/deals-fees/deals/${id}`, "POST", { status: "draft" }, true))
    await this.api(`/admin/deals-fees/deals/${id}`, "POST", { status: "active" }, true)
  }

  async restore() {
    await restoreAll(this.restorations, async () => {
      const cleanup = await this.harness.bridge.call("cleanup")
      expect(cleanup.cleaned).toBe(true)
      // Audit and inventory history are immutable; the summary records both retained counts.
    })
  }

  async enter() {
    const cookies = await this.page.context().cookies()
    expect(cookies.some((cookie) => cookie.name === "rf_age_ok")).toBe(false)
    await this.page.goto("/us/store")
    await expect(this.page.getByTestId("age-gate")).toBeVisible()
    await this.page.getByTestId("age-gate-confirm").click()
    await expect(this.page.getByTestId("age-gate")).toBeHidden()
  }

  async browseAndAdd(size = "0.25oz") {
    const product = this.harness.seed.products[0]
    await this.page.goto("/us/store?q=Checkout%20fixture")
    // Catalog fetches are cached for a minute. New test fixtures must become visible through that real path.
    await expect.poll(async () => {
      const found = await this.page.locator(`[data-testid="product-link"][href*="${product.handle}"]`).count()
      if (!found) await this.page.reload()
      return found
    }, { timeout: 100_000, intervals: [2000] }).toBeGreaterThan(0)
    await this.page.locator(`[data-testid="product-link"][href*="${product.handle}"]`).first().click()
    await expect(this.page.getByTestId("product-modal")).toBeVisible()
    await this.page.getByTestId("product-options").getByTestId("option-button").filter({ hasText: sizeLabel(size) }).click()
    await this.page.getByTestId("add-product-button").filter({ visible: true }).click()
    await this.savedItems(1)
    await this.page.goto("/us/store?bag=1")
    await expect(this.page.getByTestId("bag-modal")).toBeVisible()
    await expect(this.page.getByTestId("bag-items")).toContainText(product.title)
    return this.cart()
  }

  /** The bag shows an item at once and saves it a moment later: the cookie comes with the first saved item. */
  async savedItems(count: number) {
    await expect.poll(async () => {
      const saved = (await this.page.context().cookies()).some((entry) => entry.name === "_medusa_cart_id")
      return saved ? (await this.cart()).items?.length || 0 : 0
    }).toBe(count)
  }

  async cart(): Promise<Row> {
    const cookie = (await this.page.context().cookies()).find((entry) => entry.name === "_medusa_cart_id")
    if (!cookie?.value) throw new Error("E2E browser has no bag cookie")
    return (await this.api(`/store/carts/${cookie.value}?fields=+credit_lines.*,+payment_collection.payment_sessions.*`)).cart
  }

  /**
   * Fills in the checkout's one screen. Contact, address, delivery and the 21+ tick are saved while the shopper goes on, so the
   * cart holds them before the only button is pressed.
   */
  async addressAndShipping(terms: ShippingTerms) {
    await this.page.getByTestId("checkout-button").click()
    await expect(this.page).toHaveURL(/\/checkout/)
    const fields: Record<string, string> = {
      "shipping-first-name-input": "Checkout",
      "shipping-last-name-input": "Fixture",
      "shipping-address-input": "1 Fixture Street",
      "shipping-address-2-input": "Apt 4",
      "shipping-postal-code-input": "90001",
      "shipping-city-input": "Fixture City",
      "shipping-email-input": this.email,
    }
    for (const [id, value] of Object.entries(fields)) await this.page.getByTestId(id).fill(value)
    await this.page.getByTestId("shipping-country-select").selectOption("us")
    await this.page.getByTestId("shipping-province-input").selectOption("CA")
    const shipping = this.page.getByTestId("delivery-option-radio").filter({ hasText: "Standard Shipping" })
    await shipping.click()
    await this.page.getByTestId("age-attest-checkbox").check()
    await expect.poll(async () => {
      const saved = await this.cart()
      return Boolean(saved.shipping_address?.address_1 && saved.shipping_methods?.length && saved.metadata?.age_verification)
    }).toBe(true)
    const cart = await this.cart()
    const rates = await this.harness.bridge.call("taxProfile", { shippingOptionId: cart.shipping_methods[0].shipping_option_id })
    // Shipping rules read item_total: fixture prices minus promotions, including item tax.
    // Credit lines and payment adjustments never participate in tier selection.
    const items = expectedCheckout({ itemSubtotalCents: terms.itemSubtotalCents,
      discountCents: terms.discountCents, shippingCents: 0, ...rates })
    const shippingCents = terms.firstOrderFreeShipping ? 0 :
      items.itemTotalCents >= 14900 ? 0 : items.itemTotalCents >= 9900 ? 399 : 1299
    const expected = expectedCheckout({ itemSubtotalCents: 0, shippingCents, ...rates })
    expect(cents(cart.shipping_total)).toBe(expected.shippingTotalCents)
    return shippingCents
  }

  /** Picks a payment method and checks the money before the press. The payment itself opens with the press. */
  async payment(name: RegExp, terms: CheckoutTerms) {
    const { shipping_methods } = await this.cart()
    const rates = await this.harness.bridge.call("taxProfile", { shippingOptionId: shipping_methods[0].shipping_option_id })
    const expected = expectedCheckout({ ...terms, ...rates })
    this.expected = expected
    this.expectedCents = expected.totalCents
    this.expectedTaxCents = expected.taxCents
    this.expectedShippingCents = expected.shippingTotalCents
    await this.page.getByTestId("payment-option-radio").filter({ hasText: name }).click()
    // The fee or the discount of a method is a line of the cart, so the button shows its total once the server has answered.
    await expect(this.page.getByTestId("submit-order-button")).toContainText(usd(expected.totalCents / 100))
    const cart = await this.cart()
    expect(cents(cart.total)).toBe(expected.totalCents)
    expect(cents(cart.item_total)).toBe(expected.itemTotalCents)
    expect(cents(cart.shipping_total)).toBe(expected.shippingTotalCents)
    expect(cents(cart.tax_total)).toBe(expected.taxCents)
    for (const [reference, amountCents, testId] of [
      ["payment_method_discount", expected.cryptoDiscountCents, "cart-crypto-discount"],
      ["payment_method_fee", -expected.cashAppFeeCents, "cart-cashapp-fee"],
    ] as const) {
      const lines = (cart.credit_lines || []).filter((line: Row) => line.reference === reference)
      expect(lines.length).toBe(amountCents ? 1 : 0)
      if (amountCents) {
        expect(cents(lines[0].amount)).toBe(amountCents)
        await expect(this.page.getByTestId(testId)).toHaveAttribute("data-value", String(Math.abs(amountCents) / 100))
      }
    }
    await this.assertCartTotal()
    return cart
  }

  /** The cart with its payment opened, the way a press leaves it when the order then fails. For orders that must be refused. */
  async openPayment(provider: string) {
    const { payment_collection: collection } = await this.api("/store/payment-collections", "POST", { cart_id: (await this.cart()).id })
    await this.api(`/store/payment-collections/${collection.id}/payment-sessions`, "POST", { provider_id: provider })
    return this.checkPayment(await this.cart())
  }

  /** One open payment, for exactly what the shopper owes. */
  checkPayment(cart: Row) {
    if (this.expectedCents === null) throw new Error("E2E requires independent totals before a payment")
    expect(cents(cart.payment_collection.amount)).toBe(this.expectedCents)
    expect(cart.payment_collection.payment_sessions.length).toBe(1)
    for (const session of cart.payment_collection.payment_sessions) expect(cents(session.amount)).toBe(this.expectedCents)
    return cart
  }

  async assertCartTotal() {
    await expect(this.page.getByTestId("cart-total")).toHaveAttribute("data-value", String(this.expectedCents! / 100))
  }

  async place(cart: Row): Promise<Row> {
    if (this.expectedCents === null) throw new Error("E2E requires independent totals before completion")
    await this.page.getByTestId("submit-order-button").click()
    await expect(this.page.getByTestId("order-complete-container")).toBeVisible()
    const id = this.page.url().match(/\/order\/([^/]+)\/confirmed/)?.[1]
    if (!id) throw new Error("E2E did not reach the confirmation route")
    const order = (await this.api(`/admin/orders/${id}?fields=+discount_subtotal,+credit_lines.*,+payment_collections.payments.*`, "GET", undefined, true)).order
    expect(cents(order.total)).toBe(this.expectedCents)
    expect(cents(order.tax_total)).toBe(this.expectedTaxCents)
    expect(cents(order.shipping_total)).toBe(this.expectedShippingCents)
    expect(cents(cart.total)).toBe(this.expectedCents)
    expect(order.payment_collections.length).toBe(1)
    for (const collection of order.payment_collections) {
      expect(cents(collection.amount)).toBe(this.expectedCents)
      expect(collection.payments.length).toBe(1)
      for (const payment of collection.payments) expect(cents(payment.amount)).toBe(this.expectedCents)
    }
    await expect(this.page.getByTestId("cart-total")).toHaveAttribute("data-value", String(this.expectedCents / 100))
    await expect(this.page.getByTestId("cart-total")).toContainText(usd(this.expectedCents / 100))
    const mail = await this.emailLog("order-confirmation", order.id)
    expect(mail.money.total_cents).toBe(this.expectedCents)
    return order
  }

  async refuseCompletion(cartId: string, reason: string) {
    const result = await this.harness.bridge.call("refuseCompletion", { cartId, reason })
    expect(result.refused).toBe(true)
    expect(result.reason_matches).toBe(true)
    expect(result.new_orders).toBe(0)
    expect(result.new_reservations).toBe(0)
    expect(result.cart_completed).toBe(false)
    expect(result.linked_order).toBe(false)
  }

  async emailLog(template: string, resourceId?: string, email = this.email): Promise<Row> {
    let found: Row | undefined
    await expect.poll(async () => {
      const rows = await this.harness.bridge.call("mail", { email, template, resourceId })
      found = rows.find((row: Row) => row.status === "success")
      return Boolean(found)
    }, { timeout: 45_000, intervals: [1000] }).toBe(true)
    // Assert the same successful resource in the masked admin log, without exposing email bodies there.
    const log = await this.api(`/admin/email/log?template=${template}&limit=200`, "GET", undefined, true)
    expect(log.emails.some((row: Row) => row.id === found?.id && row.status === "success")).toBe(true)
    expect(log.emails.every((row: Row) => !("text" in row) && !("body" in row))).toBe(true)
    return found!
  }

  async signInFixture() {
    const email = `checkout-account-${randomUUID()}@example.com`
    const customer = await this.harness.bridge.call("importedCustomer", { email })
    await this.page.goto("/us/account")
    await this.page.getByTestId("email-input").fill(email)
    try {
      await this.page.getByTestId("password-input").fill(customer.password)
    } catch {
      throw new Error("E2E fixture password field was unavailable")
    }
    await this.page.getByTestId("sign-in-button").click()
    await expect(this.page.getByTestId("login-page")).toBeHidden()
    this.email = email
    return { ...customer, email }
  }
}

function sizeLabel(size: string) {
  return ({ "0.125oz": "3.5 g", "0.25oz": "7 g", "0.5oz": "14 g", "1oz": "Oz" } as Record<string, string>)[size] || size
}

export const usd = (amount: unknown) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(amount))
export { expect }

export const test = base.extend<{ lane: CheckoutLane }, { harness: Harness }>({
  harness: [async ({ playwright }, use) => {
    const bridge = new Bridge(path.resolve(__dirname, "../../.."))
    const api = await playwright.request.newContext({
      baseURL: backendUrl,
      extraHTTPHeaders: { "x-publishable-api-key": process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY || "" },
      timeout: 30_000,
    })
    try {
      const seed = await bridge.call("prepare") as Row
      const response = await safeRequest(() => api.post("/auth/user/emailpass", { data: seed.admin }))
      if (!response.ok()) throw new Error("E2E fixture admin login failed")
      const { token } = await response.json()
      // The password lives only in process memory and is discarded after login.
      delete seed.admin
      await use({ bridge, api, seed, adminToken: token })
    } finally {
      try {
        await bridge.call("finish")
      } finally {
        await api.dispose()
        await bridge.close()
      }
    }
  }, { scope: "worker", timeout: 120_000 }],
  lane: async ({ page, harness }, use) => {
    const scriptErrors = await watchPage(page)
    await page.context().route("**/*", (route) => {
      const url = new URL(route.request().url())
      return allowedDestination(url.hostname, url.port || (url.protocol === "https:" ? 443 : 80)) ? route.continue() : route.abort("blockedbyclient")
    })
    await page.context().routeWebSocket("**/*", (socket) => {
      const url = new URL(socket.url())
      if (allowedDestination(url.hostname, url.port || (url.protocol === "wss:" ? 443 : 80))) socket.connectToServer()
      else socket.close()
    })
    await harness.bridge.call("beginTest")
    const lane = new CheckoutLane(page, harness)
    try {
      await lane.enableProviders()
      await use(lane)
      expect(scriptErrors, "script errors on the page").toEqual([])
    } finally {
      await closeAndCleanup(() => page.close(), () => lane.restore())
    }
  },
})
