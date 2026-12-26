const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const vm = require("node:vm")
const path = require("node:path")
const ts = require("typescript")

function laneWithTotal(reportedCents, mailCents = reportedCents, rates = { itemTaxBps: 0, shippingTaxBps: 0 }) {
  const module = { exports: {} }
  const uiAttributes = []
  const expect = (received) => ({
    toBe: (expected) => assert.equal(received, expected),
    toHaveAttribute: async (name, value) => { uiAttributes.push([received.id, name, value]) }, toHaveURL: async () => {},
    toBeVisible: async () => {}, toContainText: async () => {},
  })
  expect.poll = (read) => ({ toBe: async (expected) => assert.equal(await read(), expected) })
  const source = ts.transpileModule(fs.readFileSync(path.join(__dirname, "fixtures.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  vm.runInNewContext(source, {
    exports: module.exports, module, __dirname,
    require: (name) => name === "@playwright/test" ? { test: { extend: () => ({}) }, expect } : name === "./watch-page" ? {} : require(name),
  })
  const click = { click: async () => {}, fill: async () => {}, selectOption: async () => {}, check: async () => {}, filter: () => click }
  const page = {
    getByTestId: (id) => ({ ...click, id }),
    url: () => "/us/order/fixture-order/confirmed",
  }
  const cart = {
    id: "fixture-cart", total: reportedCents / 100, item_subtotal: 99, item_total: 99, shipping_total: 3.99, tax_total: 0, shipping_methods: [{ shipping_option_id: "fixture-shipping" }],
    shipping_address: { address_1: "1 Fixture Street" }, metadata: { age_verification: {} },
    payment_collection: { amount: reportedCents / 100, payment_sessions: [{ amount: reportedCents / 100 }] },
    credit_lines: [{ reference: "store-credit", amount: 25 }],
  }
  const lane = new module.exports.CheckoutLane(page, { bridge: { call: async () => rates } })
  lane.cart = async () => cart
  lane.api = async () => ({ order: {
    ...cart, id: "fixture-order", payment_collections: [{ amount: reportedCents / 100, payments: [{ amount: reportedCents / 100 }] }],
  } })
  lane.emailLog = async () => ({ money: { total_cents: mailCents } })
  return { lane, cart, uiAttributes }
}

const creditTerms = { itemSubtotalCents: 9900, shippingCents: 399, storeCreditCents: 2500 }

test("cart, collection and session cannot all overcharge by ignoring a retained store-credit line", async () => {
  const { lane, cart } = laneWithTotal(10299)
  await assert.rejects(() => lane.payment(/Test payment/, creditTerms), /7799/)
  assert.throws(() => lane.checkPayment(cart), /7799/)
  cart.payment_collection.amount = 77.99
  assert.throws(() => lane.checkPayment(cart), /7799/)
  cart.payment_collection.payment_sessions[0].amount = 77.99
  assert.equal(lane.checkPayment(cart), cart)
})

test("order and payment amounts cannot ignore credit even when the checkout cart is correct", async () => {
  const { lane } = laneWithTotal(10299)
  lane.expectedCents = 7799
  lane.expectedShippingCents = 399
  await assert.rejects(() => lane.place({ total: 77.99, shipping_total: 3.99 }), /7799/)
})

test("confirmation email must carry the independent amount owed", async () => {
  const { lane, cart } = laneWithTotal(7799, 10299)
  await lane.payment(/Test payment/, creditTerms)
  await assert.rejects(() => lane.place(cart), /7799/)
})

test("independent integer totals include taxes, discounts, shipping, fees and both credit lines", () => {
  const { expectedCheckout } = require("./safety.cjs")
  assert.equal(typeof expectedCheckout, "function", "checkout must derive fixture totals independently")
  assert.equal(expectedCheckout({ ...creditTerms, cryptoDiscountBps: 500 }).totalCents, 7304)
  assert.equal(expectedCheckout({ itemSubtotalCents: 9900, shippingCents: 399, cashAppFeeBps: 500 }).totalCents, 10814)
  assert.equal(expectedCheckout({ itemSubtotalCents: 60000, discountCents: 10000, shippingCents: 0 }).totalCents, 50000)
  const taxed = expectedCheckout({ itemSubtotalCents: 10000, discountCents: 1000, shippingCents: 1000,
    itemTaxBps: 725, shippingTaxBps: 500, storeCreditCents: 2000 })
  assert.equal(taxed.taxCents, 703)
  assert.equal(taxed.totalCents, 8703)
  assert.throws(() => expectedCheckout({ itemSubtotalCents: 9900.5, shippingCents: 399 }))
})

for (const shippingCents of [1299, 399, 0]) {
  test(`shipping assertion includes configured tax for tier ${shippingCents}`, async () => {
    const { lane, cart } = laneWithTotal(0, 0, { itemTaxBps: 725, shippingTaxBps: 500 })
    cart.shipping_total = (shippingCents + Math.round(shippingCents * 0.05)) / 100
    const terms = { itemSubtotalCents: shippingCents === 1299 ? 8000 : shippingCents === 399 ? 9900 : 14900 }
    await lane.addressAndShipping(terms)
    cart.shipping_total += 0.01
    await assert.rejects(() => lane.addressAndShipping(terms))
  })
}

for (const mode of ["crypto", "cashapp"]) {
  test(`${mode} adjustments and UI include item and shipping tax independently`, async () => {
    const terms = { ...creditTerms, ...(mode === "crypto" ? { cryptoDiscountBps: 500 } : { cashAppFeeBps: 500 }) }
    const rates = { itemTaxBps: 725, shippingTaxBps: 500 }
    // Literal expectations independently calculated: items 106.18, shipping 4.19, discount 5.31, fee 5.52.
    const expected = mode === "crypto" ? 8006 : 9089
    const { lane, cart, uiAttributes } = laneWithTotal(expected, expected, rates)
    cart.item_total = 106.18
    cart.shipping_total = 4.19
    cart.tax_total = 7.38
    cart.credit_lines.push(mode === "crypto" ? { reference: "payment_method_discount", amount: 5.31 } :
      { reference: "payment_method_fee", amount: -5.52 })
    await lane.payment(/payment/, terms)
    assert.deepEqual(uiAttributes, [
      [mode === "crypto" ? "cart-crypto-discount" : "cart-cashapp-fee", "data-value", mode === "crypto" ? "5.31" : "5.52"],
      ["cart-total", "data-value", String(expected / 100)],
    ])
    assert.equal(lane.expected.itemTotalCents, 10618)
    assert.equal(lane.expected.cryptoDiscountCents, mode === "crypto" ? 531 : 0)
    assert.equal(lane.expected.cashAppFeeCents, mode === "cashapp" ? 552 : 0)
    cart.credit_lines[1].amount = mode === "crypto" ? 4.95 : -5.15
    await assert.rejects(() => lane.payment(/payment/, terms))
  })
}


for (const [name, terms, shippingCents] of [
  ["item tax crosses $99", { itemSubtotalCents: 9899, itemTaxBps: 725 }, 399],
  ["item tax crosses $149", { itemSubtotalCents: 14000, itemTaxBps: 725 }, 0],
  ["promotion crosses below $99", { itemSubtotalCents: 10000, discountCents: 1000, itemTaxBps: 725 }, 1299],
  ["promotion crosses below $149", { itemSubtotalCents: 14900, discountCents: 1000, itemTaxBps: 0 }, 399],
  ["rounding reaches $99", { itemSubtotalCents: 9231, itemTaxBps: 725 }, 399],
  ["rounding stays below $99", { itemSubtotalCents: 9230, itemTaxBps: 725 }, 1299],
  ["rounding reaches $149", { itemSubtotalCents: 13893, itemTaxBps: 725 }, 0],
  ["rounding stays below $149", { itemSubtotalCents: 13892, itemTaxBps: 725 }, 399],
  ["credit and payment adjustments leave tier unchanged", { itemSubtotalCents: 9899, itemTaxBps: 725,
    storeCreditCents: 2500, cryptoDiscountBps: 500, cashAppFeeBps: 500 }, 399],
  ["first-order promotion waives tier", { itemSubtotalCents: 9899, itemTaxBps: 725, firstOrderFreeShipping: true }, 0],
]) {
  test(`shipping tier derives from independent fixture inputs: ${name}`, async () => {
    const { lane, cart } = laneWithTotal(0, 0, { itemTaxBps: terms.itemTaxBps, shippingTaxBps: 500 })
    // Poison the reported item total: it must never select the oracle's tier.
    cart.item_total = 9999
    cart.shipping_total = (shippingCents + Math.round(shippingCents * 0.05)) / 100
    assert.equal(await lane.addressAndShipping(terms), shippingCents)
    cart.shipping_total += 0.01
    await assert.rejects(() => lane.addressAndShipping(terms))
  })
}
