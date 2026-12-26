const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const vm = require("node:vm")
const path = require("node:path")
const ts = require("typescript")
const { expectedCheckout, exactStablecoinAmount } = require("./safety.cjs")

// Execute the actual scenario callbacks, substituting transport and browser operations only.
// Helpers have their own regression tests; this catches tax-free assumptions in their callers.
function scenarios() {
  const registered = new Map()
  const register = (name, callback) => registered.set(name, callback)
  register.setTimeout = () => {}
  const expect = (received) => ({
    toBe: (expected) => assert.equal(received, expected),
    not: { toBe: (expected) => assert.notEqual(received, expected), toContain: (text) => assert.ok(!received.includes(text)) },
    toEqual: (expected) => assert.deepEqual(Array.from(received), Array.from(expected)),
    toBeNull: () => assert.equal(received, null),
    toHaveLength: (expected) => assert.equal(received.length, expected),
    toHaveAttribute: async (name, expected) => {
      if (name === "data-value") assert.equal(received.value, expected)
      if (name === "href") assert.equal(received.href, expected)
    },
    toContainText: async () => {}, toHaveText: async () => {},
    toHaveCount: async () => {}, toBeDisabled: async () => {},
    toHaveURL: async () => {}, toBeVisible: async () => {},
  })
  expect.poll = (read) => ({ toBe: async (expected) => assert.equal(await read(), expected) })
  const source = ts.transpileModule(fs.readFileSync(path.join(__dirname, "checkout.spec.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  vm.runInNewContext(source, {
    exports: {}, require: (name) => name === "./fixtures" ? {
      test: register, expect, usd: (amount) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amount),
    } : require(name),
  })
  const fixture = { exports: {} }
  const fixtureSource = ts.transpileModule(fs.readFileSync(path.join(__dirname, "fixtures.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  vm.runInNewContext(fixtureSource, {
    exports: fixture.exports, module: fixture, __dirname,
    require: (name) => name === "@playwright/test" ? { test: { extend: () => ({}) }, expect } : name === "./watch-page" ? {} : require(name),
  })
  return { registered, CheckoutLane: fixture.exports.CheckoutLane }
}

for (const itemTaxBps of [0, 725, 6000]) {
  for (const selector of ["guest checkout below", "guest checkout exactly $99", "guest checkout exactly $149",
    "crypto discount", "Cash App fee is", "mix-and-match bundle", "a FIRE20-style",
    "an order needs the 21+ tick", "rewards earn only", "first-order free shipping", "completion refuses stale Cash App", "completion refuses a stale payment", "completion refuses store credit",
    "completion refuses an authorized Cash App"]) {
    test(`scenario has no tax-free assumptions (${itemTaxBps} bps): ${selector}`, async () => {
      const { registered, CheckoutLane } = scenarios()
      const callback = [...registered].find(([name]) => name.startsWith(selector))?.[1]
      assert.equal(typeof callback, "function")
      const crypto = selector.startsWith("crypto")
      const cashapp = selector.startsWith("Cash App")
      const bundle = selector.startsWith("mix-and-match")
      const promo = selector.startsWith("a FIRE20")
      const firstOrder = selector.startsWith("first-order")
      const rewards = selector.startsWith("rewards")
      const credit = crypto || rewards || selector.startsWith("completion refuses store credit")
      const subtotal = promo ? 60000 : bundle ? 9500 : selector.includes("$149") ? 14900 : (selector.includes("below") || firstOrder) ? 9899 : 9900
      // Literal fixture expectations: 98.99 + 7.18 item tax crosses $99.
      // No production shipping helper or reported cart total chooses the expected tier.
      const shipping = promo || subtotal === 14900 || itemTaxBps === 6000 ? 0 : subtotal < 9900 && itemTaxBps === 0 ? 1299 : 399
      const expected = expectedCheckout({ itemSubtotalCents: subtotal, shippingCents: shipping,
        discountCents: promo ? 10000 : 0, storeCreditCents: credit ? 2500 : 0,
        itemTaxBps, shippingTaxBps: 500, cryptoDiscountBps: crypto ? 500 : 0, cashAppFeeBps: cashapp ? 500 : 0 })
      const openedPayment = () => ({ amount: expected.totalCents / 100, payment_sessions: [{ id: "fixture-session", amount: expected.totalCents / 100,
        provider_id: crypto ? "pp_crypto_default" : "pp_cashapp_default", data: { amount: expected.totalCents / 100 } }] })
      const cart = {
        id: "fixture-cart", customer_id: null, item_subtotal: subtotal / 100,
        shipping_address: { address_1: "1 Fixture Street" }, metadata: { age_verification: {} },
        shipping_total: expected.shippingTotalCents / 100, shipping_methods: [{ shipping_option_id: "fixture-shipping" }],
        item_total: expected.itemTotalCents / 100, discount_subtotal: promo ? 100 : 0,
        discount_total: promo ? (10000 + itemTaxBps) / 100 : 0, items: bundle ? [{ metadata: { bundle: { instance_id: "fixture" } } }, { metadata: { bundle: { instance_id: "fixture" } } }] : [{}],
        credit_lines: credit ? [{ reference: "store-credit", amount: 25 }, ...(crypto ? [{ reference: "payment_method_discount", amount: expected.cryptoDiscountCents / 100 }] : [])] :
          cashapp ? [{ reference: "payment_method_fee", amount: -expected.cashAppFeeCents / 100 }] : [],
        payment_collection: selector.startsWith("an order needs") ? undefined : openedPayment(),
      }
      const values = { "cart-subtotal": "99", "cart-store-credit": "25", "store-credit-applied": "2500", "cart-crypto-discount": String(expected.cryptoDiscountCents / 100),
        "cart-cashapp-fee": String(expected.cashAppFeeCents / 100), "cart-discount": "100", "deal-total": "9500" }
      const locator = (id) => ({
        value: values[id], href: `https://cash.app/$e2echeckoutfixture/${(expected.totalCents / 100).toFixed(2)}`,
        click: async () => {}, fill: async () => {}, selectOption: async () => {}, check: async () => {}, uncheck: async () => {}, count: async () => 1,
        getByTestId: locator, filter: () => locator(id),
      })
      const page = { getByTestId: locator, locator, goto: async () => {}, reload: async () => {}, content: async () => "" }
      let mailCalls = 0
      let bagCount = 0
      let currentShipping = shipping
      let captured = false
      const lane = {
        expected, expectedCents: expected.totalCents,
        harness: { api: { post: async () => ({ status: () => 400, json: async () => ({ type: "error", message: "Age verification refused" }) }) }, seed: { dealId: "fixture-deal", products: [{ id: "a", title: "Fixture A" }, { id: "b", title: "Fixture B" }] }, bridge: {
          call: async (method) => {
            if (method === "taxProfile") return { itemTaxBps, shippingTaxBps: 500 }
            if (method === "stalePaymentAmount") return { stale_amount: true }
            if (method === "canceledCashApp") return { session_authorized: true, payment_canceled: true }
            if (method === "stock") return { stocked_units: 160, reserved_units: bundle ? 2 : 1 }
            if (method === "mail") return mailCalls++ ? [{ status: "success" }] : []
            throw new Error("Unexpected fixture command")
          },
        } },
        settings: async () => {}, enter: async () => {}, activateDeal: async () => {},
        signInFixture: async () => ({ id: "fixture-customer" }), cart: async () => cart,
        savedItems: async (count) => { assert.equal(count, cart.items.length) },
        browseAndAdd: async () => {
          if (firstOrder) {
            currentShipping = bagCount++ === 0 ? 0 : shipping
            cart.shipping_total = (currentShipping + Math.round(currentShipping * 0.05)) / 100
            cart.shipping_methods[0].adjustments = bagCount === 1 ? [{ code: "FIRST-ORDER-FREE-SHIPPING" }] : []
          }
          return cart
        },
        addressAndShipping: CheckoutLane.prototype.addressAndShipping,
        openPayment: CheckoutLane.prototype.openPayment, checkPayment: CheckoutLane.prototype.checkPayment,
        payment: async (_name, terms) => {
          assert.equal(terms.itemSubtotalCents, subtotal)
          assert.equal(terms.shippingCents, currentShipping)
          return cart
        },
        place: async () => ({ ...cart, id: "fixture-order", payment_status: "authorized", created_at: "2000-01-01",
          payment_collections: [{ payments: [{ id: "fixture-payment", data: { amount: expected.totalCents / 100 } }] }] }),
        refuseCompletion: async () => {}, emailLog: async () => ({ money: { amount_cents: expected.totalCents, store_credit_cents: -2500 } }),
        api: async (route) => {
          if (route.includes("/admin/payments/")) { captured = true; return {} }
          if (route.includes("/admin/loyalty/")) return {
            summary: { store_credit_cents: captured ? 370 : 0 },
            entries: captured ? [{ reason: "earned" }] : [],
            earnings: captured ? [{ order_id: "fixture-order", earned_cents: 370 }] : [],
          }
          if (route.includes("/quote")) return { complete: true, total_cents: 9500, list_cents: 19798 }
          if (route.includes("/crypto/payment-sessions/")) return { payment_session: { verified: false, data: {
            token: "usdc", chain: "polygon", amount_usd_cents: expected.totalCents, dust: "1", decimals: 6,
            amount: exactStablecoinAmount(expected.totalCents, "1", 6), verification: null,
          } } }
          if (route.includes("/admin/orders/")) return { order: { payment_status: "captured" } }
          if (route === "/store/payment-collections") return { payment_collection: { id: "fixture-collection" } }
          if (route.endsWith("/payment-sessions")) cart.payment_collection = openedPayment()
          return {}
        },
      }
      lane.page = page
      await callback({ lane, page })
    })
  }
}
