import { randomUUID } from "node:crypto"
import { test, expect, usd } from "./fixtures"
import { cents, exactStablecoinAmount } from "./safety.cjs"

test("age gate blocks entry, traps focus and remembers the attestation", async ({ lane, page, context }) => {
  expect(await context.cookies()).toEqual([])
  await page.goto("/us/store")
  await expect(page.getByTestId("age-gate")).toBeVisible()
  await expect(page.locator("#rf-content")).toHaveAttribute("inert", "")
  await page.keyboard.press("Escape")
  await expect(page.getByTestId("age-gate")).toBeVisible()
  await page.getByTestId("age-gate-leave").focus()
  await page.keyboard.press("Tab")
  await expect(page.getByTestId("age-gate-confirm")).toBeFocused()
  await page.getByTestId("age-gate-confirm").click()
  await expect(page.getByTestId("age-gate")).toBeHidden()
  await expect(page.locator("#rf-content")).not.toHaveAttribute("inert")
  expect((await context.cookies()).find((cookie) => cookie.name === "rf_age_ok")?.value).toBe("1")
  await page.reload()
  await expect(page.getByTestId("age-gate")).toBeHidden()
  expect(lane.harness.seed.products).toHaveLength(2)
})

for (const tier of [
  { name: "below $99", size: "0.125oz", itemCents: 9899 },
  { name: "exactly $99", size: "0.25oz", itemCents: 9900 },
  { name: "exactly $149", size: "0.5oz", itemCents: 14900 },
]) {
  test(`guest checkout ${tier.name}: browse, sheet, size, bag, one screen with the 21+ tick, test payment and confirmation`, async ({ lane, page }) => {
    await lane.enter()
    const bag = await lane.browseAndAdd(tier.size)
    expect(cents(bag.item_subtotal)).toBe(tier.itemCents)
    expect(bag.customer_id || null).toBeNull()
    await expect(page.getByTestId("cart-subtotal")).toContainText(usd(tier.itemCents / 100))
    const shippingCents = await lane.addressAndShipping({ itemSubtotalCents: tier.itemCents })
    const cart = await lane.payment(/Test payment/, { itemSubtotalCents: tier.itemCents, shippingCents })
    const order = await lane.place(cart)
    expect(order.items).toHaveLength(1)
    expect(order.payment_status).toBe("authorized")
    const stock = await lane.harness.bridge.call("stock")
    expect(stock.stocked_units).toBe(160)
    expect(stock.reserved_units).toBe(1)
  })
}

test("an order needs the 21+ tick, and forged age metadata cannot complete a cart", async ({ lane, page }) => {
  await lane.enter()
  await lane.browseAndAdd()
  const shippingCents = await lane.addressAndShipping({ itemSubtotalCents: 9900 })
  await lane.payment(/Test payment/, { itemSubtotalCents: 9900, shippingCents })
  await page.getByTestId("age-attest-checkbox").uncheck()
  await page.getByTestId("submit-order-button").click()
  await expect(page.getByTestId("field-error")).toContainText("21")
  // The page stopped the press: no payment was opened and nothing was ordered.
  const cart = await lane.cart()
  expect(cart.payment_collection?.payment_sessions?.length || 0).toBe(0)
  expect(cart.completed_at || null).toBeNull()
  // And past the page: everything an order needs is there, except a record that this store signed.
  await lane.openPayment("pp_system_default")
  await lane.api(`/store/carts/${cart.id}`, "POST", { metadata: { age_verification: {
    attested_at: new Date().toISOString(), cart_id: cart.id, sig: "forged-fixture-signature",
  } } })
  const response = await lane.harness.api.post(`/store/carts/${cart.id}/complete`, { maxRedirects: 0 })
  expect(response.status()).toBe(400)
  const result = await response.json()
  expect(result.type).not.toBe("order")
  expect(/age|21|verification/i.test(String(result.message))).toBe(true)
})

test("a press too early goes to the first mistake, and a tick made after it is mended stays", async ({ lane, page }) => {
  await lane.enter()
  await lane.browseAndAdd()
  await page.getByTestId("checkout-button").click()
  const state = page.getByTestId("shipping-province-input")
  const tick = page.getByTestId("age-attest-checkbox")
  for (const [name, value] of Object.entries({ "first-name": "Checkout", "last-name": "Fixture", address: "1 Fixture Street", "postal-code": "90001", city: "Fixture City", email: lane.email })) {
    await page.getByTestId(`shipping-${name}-input`).fill(value)
  }
  // On a phone the state is out of sight from here.
  const toTheEnd = () => page.evaluate(() => scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }))
  await toTheEnd()
  await page.getByTestId("submit-order-button").click()
  await expect(state).toBeFocused()
  await expect(state).toBeInViewport()

  await toTheEnd()
  await state.selectOption("CA")
  await expect(page.getByTestId("field-error")).toHaveCount(1)
  await tick.click()
  await expect(tick).toBeChecked()
  await expect(page.getByTestId("field-error")).toHaveCount(0)
})

test("a verified synthetic imported account receives a claim link in the local email log", async ({ lane, page }) => {
  await lane.enter()
  await lane.harness.bridge.call("importedCustomer", { email: lane.email })
  await page.goto("/us/account?view=claim")
  await page.getByTestId("claim-email-input").fill(lane.email)
  await page.getByTestId("claim-submit-button").click()
  await expect(page.getByTestId("claim-account-sent")).toBeVisible()
  const mail = await lane.emailLog("claim-your-account")
  // Boolean assertions avoid printing the one-time token if an assertion fails.
  expect(mail.checks.reset_link).toBe(true)
  expect(mail.checks.claim_window).toBe(true)
  expect(mail.checks.lane_url).toBe(true)
})

test("rewards earn only after capture and store credit agrees in bag, checkout, payment, order and email", async ({ lane, page }) => {
  await lane.settings("/admin/loyalty/settings", {
    program_enabled: true, earn_tiers: [{ from_cents: 0, rate_percent: 5 }], earn_multiplier_percent: 100,
    hold_days: 0, min_redeem_order_cents: 5000, max_redeem_percent: 100, min_cash_due_cents: 100,
  })
  await lane.enter()
  const customer = await lane.signInFixture()
  await lane.api(`/admin/loyalty/customers/${customer.id}/adjust`, "POST", {
    amount_cents: 2500, reason: "E2E fixture credit", request_id: randomUUID(),
  }, true)
  await lane.browseAndAdd()
  await page.getByTestId("store-credit-use-all").click()
  await expect.poll(async () => (await lane.cart()).credit_lines.find((line: any) => line.reference === "store-credit")?.amount).toBe(25)
  await expect(page.getByTestId("bag-store-credit").getByTestId("store-credit-applied")).toHaveAttribute("data-value", "2500")
  await expect(page.getByTestId("cart-subtotal")).toHaveAttribute("data-value", "99")
  const shippingCents = await lane.addressAndShipping({ itemSubtotalCents: 9900 })
  const cart = await lane.payment(/Test payment/, { itemSubtotalCents: 9900, shippingCents, storeCreditCents: 2500 })
  await expect(page.getByTestId("cart-store-credit")).toHaveAttribute("data-value", "25")
  const order = await lane.place(cart)
  await expect(page.getByTestId("cart-store-credit")).toHaveAttribute("data-value", "25")
  await expect.poll(async () => (await lane.api(`/admin/loyalty/customers/${customer.id}`, "GET", undefined, true)).summary.store_credit_cents).toBe(0)
  const before = await lane.api(`/admin/loyalty/customers/${customer.id}`, "GET", undefined, true)
  expect(before.entries.filter((entry: any) => entry.reason === "earned")).toHaveLength(0)
  const payment = order.payment_collections.flatMap((collection: any) => collection.payments)[0]
  await lane.api(`/admin/payments/${payment.id}/capture`, "POST", {}, true)
  await expect.poll(async () => (await lane.api(`/admin/loyalty/customers/${customer.id}`, "GET", undefined, true)).summary.store_credit_cents).toBe(370)
  const earned = await lane.api(`/admin/loyalty/customers/${customer.id}`, "GET", undefined, true)
  expect(earned.entries.filter((entry: any) => entry.reason === "earned")).toHaveLength(1)
  expect(earned.earnings.find((earning: any) => earning.order_id === order.id)?.earned_cents).toBe(370)
  const confirmed = await lane.emailLog("order-confirmation", order.id)
  expect(confirmed.money.store_credit_cents).toBe(-2500)
})

test("first-order free shipping applies once and restores the normal tier for the same buyer", async ({ lane }) => {
  await lane.settings("/admin/deals-fees/settings", { first_order_free_shipping_enabled: true, first_order_min_subtotal_cents: 4900 })
  await lane.enter()
  await lane.browseAndAdd("0.125oz")
  const firstShippingCents = await lane.addressAndShipping({ itemSubtotalCents: 9899, firstOrderFreeShipping: true })
  const first = await lane.payment(/Test payment/, { itemSubtotalCents: 9899, shippingCents: firstShippingCents })
  expect(first.shipping_methods.some((method: any) => method.adjustments.some((adjustment: any) => adjustment.code === "FIRST-ORDER-FREE-SHIPPING"))).toBe(true)
  await lane.place(first)
  await lane.browseAndAdd("0.125oz")
  const secondShippingCents = await lane.addressAndShipping({ itemSubtotalCents: 9899 })
  const second = await lane.payment(/Test payment/, { itemSubtotalCents: 9899, shippingCents: secondShippingCents })
  expect(second.shipping_methods.flatMap((method: any) => method.adjustments).some((adjustment: any) => adjustment.code === "FIRST-ORDER-FREE-SHIPPING")).toBe(false)
  await lane.place(second)
})

test("crypto discount and store credit precede the exact stablecoin quote, with no chain submission", async ({ lane, page }) => {
  await lane.settings("/admin/deals-fees/settings", { crypto_discount_enabled: true, crypto_discount_percent: 5 })
  await lane.settings("/admin/loyalty/settings", { program_enabled: true, hold_days: 0, min_redeem_order_cents: 5000 })
  await lane.enter()
  const customer = await lane.signInFixture()
  await lane.api(`/admin/loyalty/customers/${customer.id}/adjust`, "POST", {
    amount_cents: 2500, reason: "E2E fixture credit", request_id: randomUUID(),
  }, true)
  await lane.browseAndAdd()
  await page.getByTestId("store-credit-use-all").click()
  await expect.poll(async () => (await lane.cart()).credit_lines.some((line: any) => line.reference === "store-credit")).toBe(true)
  const shippingCents = await lane.addressAndShipping({ itemSubtotalCents: 9900 })
  await lane.payment(/^Crypto/, { itemSubtotalCents: 9900, shippingCents, cryptoDiscountBps: 500, storeCreditCents: 2500 })
  await page.getByTestId("submit-order-button").click()
  await expect(page).toHaveURL(/step=review/)
  await expect(page.getByTestId("crypto-payment")).toBeVisible()
  const cart = lane.checkPayment(await lane.cart())
  expect(cents(cart.credit_lines.find((line: any) => line.reference === "store-credit").amount)).toBe(2500)
  const session = cart.payment_collection.payment_sessions.find((row: any) => row.provider_id === "pp_crypto_default")
  const live = (await lane.api(`/store/crypto/payment-sessions/${session.id}`)).payment_session
  const quote = live.data
  expect(quote.token).toBe("usdc")
  expect(quote.chain).toBe("polygon")
  expect(Number(quote.amount_usd_cents)).toBe(lane.expectedCents)
  expect(quote.amount).toBe(exactStablecoinAmount(lane.expectedCents!, quote.dust, quote.decimals))
  expect(live.verified).toBe(false)
  expect(quote.verification).toBeNull()
  await expect(page.getByTestId("crypto-amount")).toHaveText(`${quote.amount_display} ${quote.symbol}`)
  await expect(page.getByTestId("submit-order-button")).toBeDisabled()
  await lane.refuseCompletion(cart.id, "unverified_crypto")
})

test("completion refuses stale Cash App pricing with no order or reservation", async ({ lane }) => {
  await lane.settings("/admin/deals-fees/settings", { cashapp_fee_enabled: true, cashapp_fee_percent: 5 })
  await lane.enter()
  await lane.browseAndAdd()
  const shippingCents = await lane.addressAndShipping({ itemSubtotalCents: 9900 })
  await lane.payment(/^Cash App/, { itemSubtotalCents: 9900, shippingCents, cashAppFeeBps: 500 })
  const cart = await lane.openPayment("pp_cashapp_default")
  await lane.settings("/admin/deals-fees/settings", { cashapp_fee_percent: 6 })
  await lane.refuseCompletion(cart.id, "stale_pricing")
})

test("completion refuses a stale payment session amount even with unchanged pricing rules", async ({ lane }) => {
  await lane.enter()
  await lane.browseAndAdd()
  const shippingCents = await lane.addressAndShipping({ itemSubtotalCents: 9900 })
  await lane.payment(/^Cash App/, { itemSubtotalCents: 9900, shippingCents })
  const cart = await lane.openPayment("pp_cashapp_default")
  const state = await lane.harness.bridge.call("stalePaymentAmount", { cartId: cart.id })
  expect(state.stale_amount).toBe(true)
  await lane.refuseCompletion(cart.id, "stale_pricing")
})

test("completion refuses store credit switched off after reservation", async ({ lane, page }) => {
  await lane.settings("/admin/loyalty/settings", {
    program_enabled: true, min_redeem_order_cents: 5000, max_redeem_percent: 100, min_cash_due_cents: 100,
  })
  await lane.enter()
  const customer = await lane.signInFixture()
  await lane.api(`/admin/loyalty/customers/${customer.id}/adjust`, "POST", {
    amount_cents: 2500, reason: "E2E fixture credit", request_id: randomUUID(),
  }, true)
  await lane.browseAndAdd()
  await page.getByTestId("store-credit-use-all").click()
  await expect.poll(async () => (await lane.cart()).credit_lines.some((line: any) => line.reference === "store-credit")).toBe(true)
  const shippingCents = await lane.addressAndShipping({ itemSubtotalCents: 9900 })
  await lane.payment(/^Cash App/, { itemSubtotalCents: 9900, shippingCents, storeCreditCents: 2500 })
  const cart = await lane.openPayment("pp_cashapp_default")
  await lane.settings("/admin/loyalty/settings", { program_enabled: false })
  await lane.refuseCompletion(cart.id, "unavailable_credit")
})

test("completion refuses an authorized Cash App session whose payment was canceled", async ({ lane, page }) => {
  await lane.enter()
  await lane.browseAndAdd()
  const shippingCents = await lane.addressAndShipping({ itemSubtotalCents: 9900 })
  await lane.payment(/^Cash App/, { itemSubtotalCents: 9900, shippingCents })
  const cart = await lane.openPayment("pp_cashapp_default")
  // A press that was stopped leaves a payment open like this one. The cashtag in it is for the page of an order.
  for (const address of ["/us/cart", "/us/checkout"]) {
    await page.goto(address)
    expect(await page.content()).not.toContain("e2echeckoutfixture")
  }
  const state = await lane.harness.bridge.call("canceledCashApp", { cartId: cart.id })
  expect(state.session_authorized).toBe(true)
  expect(state.payment_canceled).toBe(true)
  await lane.refuseCompletion(cart.id, "canceled_cashapp")
})

test("Cash App fee is in the instructions; staff Mark paid captures once and logs payment-received email", async ({ lane, page }) => {
  test.setTimeout(900_000)
  await lane.settings("/admin/deals-fees/settings", { cashapp_fee_enabled: true, cashapp_fee_percent: 5 })
  await lane.enter()
  await lane.browseAndAdd()
  const shippingCents = await lane.addressAndShipping({ itemSubtotalCents: 9900 })
  const cart = await lane.payment(/^Cash App/, { itemSubtotalCents: 9900, shippingCents, cashAppFeeBps: 500 })
  await expect(page.getByTestId("payment-option-radio").filter({ hasText: /^Cash App/ })).toContainText("5% Cash App processing fee")
  await expect(page.getByTestId("cashapp-open-link")).toHaveCount(0) // nothing to pay before there is an order
  const order = await lane.place(cart)
  await expect(page.getByTestId("cashapp-instructions")).toContainText(usd(lane.expectedCents! / 100))
  await expect(page.getByTestId("cashapp-open-link")).toHaveAttribute("href", `https://cash.app/$e2echeckoutfixture/${(lane.expectedCents! / 100).toFixed(2)}`)
  expect(order.payment_status).toBe("authorized")
  await expect(page.getByTestId("cashapp-status")).toContainText(/waiting/i)
  const payment = order.payment_collections.flatMap((collection: any) => collection.payments)[0]
  expect(cents(payment.data.amount)).toBe(lane.expectedCents)
  const initialEmails = await lane.harness.bridge.call("mail", { email: lane.email, template: "payment-received", resourceId: order.id })
  expect(initialEmails).toHaveLength(0)
  // This is a real elapsed delay. Captures inside ten minutes are intentionally covered by the confirmation.
  const afterWindow = Date.parse(order.created_at) + 10 * 60_000 + 2000
  while (Date.now() < afterWindow) await page.waitForTimeout(Math.min(30_000, afterWindow - Date.now()))
  const capture = { amount_received: (lane.expectedCents! / 100).toFixed(2), cashapp_txn_id: `E2E-${randomUUID()}` }
  await lane.api(`/admin/cashapp/payments/${payment.id}/capture`, "POST", capture, true)
  await lane.api(`/admin/cashapp/payments/${payment.id}/capture`, "POST", capture, true)
  await expect.poll(async () => (await lane.api(`/admin/orders/${order.id}`, "GET", undefined, true)).order.payment_status).toBe("captured")
  const mail = await lane.emailLog("payment-received", order.id)
  expect(mail.money.amount_cents).toBe(lane.expectedCents)
  const mails = await lane.harness.bridge.call("mail", { email: lane.email, template: "payment-received", resourceId: order.id })
  expect(mails.filter((row: any) => row.status === "success")).toHaveLength(1)
  await page.reload()
  await expect(page.getByTestId("cashapp-status")).toContainText("Payment confirmed")
})

test("mix-and-match bundle quote equals signed bag lines and the completed order", async ({ lane, page }) => {
  await lane.activateDeal()
  await lane.enter()
  await page.goto("/us/deals")
  const card = page.locator(`[data-testid="deal-card"][data-deal-id="${lane.harness.seed.dealId}"]`)
  await expect.poll(async () => {
    const count = await card.count()
    if (!count) await page.reload()
    return count
  }, { timeout: 100_000, intervals: [2000] }).toBe(1)
  await card.getByTestId("deal-toggle").click()
  for (const product of lane.harness.seed.products) {
    await card.getByTestId("deal-product").filter({ hasText: product.title }).getByTestId("stepper-increase").click()
  }
  await expect(card.getByTestId("deal-progress")).toContainText("2 of 2 chosen")
  const quote = await lane.api(`/store/deals/${lane.harness.seed.dealId}/quote`, "POST", {
    variation_index: 0, selections: lane.harness.seed.products.map((product: any) => ({ product_id: product.id, quantity: 1 })),
  })
  expect(quote.complete).toBe(true)
  expect(quote.total_cents).toBe(9500)
  expect(quote.list_cents).toBe(19798)
  await expect(card.getByTestId("deal-total")).toHaveAttribute("data-value", "9500")
  await card.getByTestId("deal-add").click()
  await lane.savedItems(2)
  await page.goto("/us/deals?bag=1")
  await expect(page.getByTestId("cart-item-bundle")).toHaveCount(2)
  const bag = await lane.cart()
  expect(cents(bag.item_subtotal)).toBe(quote.total_cents)
  const instances = new Set(bag.items.map((item: any) => item.metadata.bundle.instance_id))
  expect(instances.size).toBe(1)
  const shippingCents = await lane.addressAndShipping({ itemSubtotalCents: 9500 })
  const order = await lane.place(await lane.payment(/Test payment/, { itemSubtotalCents: 9500, shippingCents }))
  expect(cents(order.item_total)).toBe(lane.expected!.itemTotalCents)
  expect(new Set(order.items.map((item: any) => item.metadata.bundle.instance_id))).toEqual(instances)
  const stock = await lane.harness.bridge.call("stock")
  expect(stock.stocked_units).toBe(160)
  expect(stock.reserved_units).toBe(2)
})

test("a FIRE20-style percentage promotion is capped to $100 before payment and order completion", async ({ lane, page }) => {
  const code = `E2E-FIRE20-${randomUUID().slice(0, 8)}`
  await lane.api("/admin/promotions", "POST", {
    code, type: "standard", status: "active", is_automatic: false,
    application_method: { type: "percentage", target_type: "items", allocation: "across", value: 20, currency_code: "usd" },
  }, true)
  await lane.settings("/admin/deals-fees/settings", { promotion_caps_enabled: true, promotion_caps: [{ code, max_discount_cents: 10000 }] })
  await lane.enter()
  await lane.browseAndAdd("1oz")
  await page.getByTestId("apply-promo-button").click()
  await page.getByTestId("discount-input").fill(code)
  await page.getByTestId("discount-apply-button").click()
  await expect.poll(async () => cents((await lane.cart()).discount_subtotal)).toBe(10000)
  const bag = await lane.cart()
  expect(cents(bag.item_subtotal)).toBe(60000)
  const shippingCents = await lane.addressAndShipping({ itemSubtotalCents: 60000, discountCents: 10000 })
  const cart = await lane.payment(/Test payment/, { itemSubtotalCents: 60000, discountCents: 10000, shippingCents })
  await expect(page.getByTestId("cart-discount")).toHaveAttribute("data-value", "100")
  const order = await lane.place(cart)
  expect(cents(order.discount_subtotal)).toBe(10000)
  expect(cents(order.item_total)).toBe(lane.expected!.itemTotalCents)
})
