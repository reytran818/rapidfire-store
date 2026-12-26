const { test } = require("node:test")
const assert = require("node:assert/strict")
const { checkEnvironment, allowedDestination, exactStablecoinAmount, cents, selectThresholdItems, safeRequest, nonCatalogTable } = require("./safety.cjs")

const safe = () => ({
  NODE_ENV: "development",
  DATABASE_URL: "postgres://fixture:fixture@127.0.0.1:5432/rl_e2e_checkout_tests_3",
  REDIS_URL: "redis://127.0.0.1:12990/3",
  ALLOW_TEST_PAYMENT_PROVIDER: "true",
  EMAIL_PROVIDER: "local",
  MEDUSA_BACKEND_URL: "http://127.0.0.1:12030",
  NEXT_PUBLIC_MEDUSA_BACKEND_URL: "http://127.0.0.1:12030",
  NEXT_PUBLIC_BASE_URL: "http://127.0.0.1:12031",
  STOREFRONT_URL: "http://127.0.0.1:12031",
  NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: "fixture",
})

test("refuse the disabled payment flag without changing it", () => {
  const env = { ...safe(), ALLOW_TEST_PAYMENT_PROVIDER: "0" }
  assert.throws(() => checkEnvironment(env), /payment provider is disabled/)
  assert.equal(env.ALLOW_TEST_PAYMENT_PROVIDER, "0")
})

test("accept only the lane database, loopback URLs and local email", () => {
  assert.doesNotThrow(() => checkEnvironment(safe()))
  for (const patch of [
    { DATABASE_URL: "postgres://fixture:fixture@127.0.0.1:5432/other" },
    { DATABASE_URL: "postgres://fixture:fixture@example.com:5432/rl_e2e_checkout_tests_3" },
    { REDIS_URL: "redis://127.0.0.1:6379/1" },
    { NODE_ENV: "production" },
    { EMAIL_PROVIDER: "resend" },
    { MEDUSA_BACKEND_URL: "http://127.0.0.1:9000" },
    { NEXT_PUBLIC_BASE_URL: "https://example.com" },
    { NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: "" },
    { OCTOPAY_API_KEY: "fixture-secret" },
    { DOTENV_KEY: "fixture-vault-key" },
    { CASHAPP_CASHTAG: "configured-recipient" },
    { CRYPTO_WALLET_POLYGON: "configured-wallet" },
    { NEXT_PUBLIC_STRIPE_KEY: "configured-public-key" },
    { APPLE_CLIENT_ID: "configured-social-client" },
    { FILE_PROVIDER: "s3" },
    { TRACKING_ENABLED: "true" },
    { NEXT_PUBLIC_TRACKING_ENABLED: "true" },
  ]) assert.throws(() => checkEnvironment({ ...safe(), ...patch }))
})

test("errors never echo a credential", () => {
  assert.throws(() => checkEnvironment({ ...safe(), RESEND_API_KEY: "do-not-echo-this" }), (error) => {
    assert.ok(!error.message.includes("do-not-echo-this"))
    return true
  })
})

test("transport failures suppress credentials and preserve successful responses", async () => {
  for (const [message, kind] of [
    ["fixture-password-and-token", "unknown reason"],
    ["apiRequestContext.fetch: socket hang up, authorization: Bearer fixture-password-and-token", "socket hang up"],
    ["apiRequestContext.post: connect ECONNREFUSED 127.0.0.1:12030 fixture-password-and-token", "ECONNREFUSED"],
    ["apiRequestContext.post: Timeout 30000ms exceeded. fixture-password-and-token", "Timeout"],
  ]) {
    await assert.rejects(() => safeRequest(async () => { throw new Error(message) }), (error) => {
      assert.equal(error.message, `E2E request failed (${kind}); sensitive request details suppressed`)
      assert.equal(error.cause, undefined)
      return true
    })
  }
  const response = { ok: true }
  assert.equal(await safeRequest(async () => response), response)
})

test("fixture refusal reports only a known table, never a provider or row value", () => {
  const tables = ["customer.Customers", "order.Orders"]
  assert.equal(nonCatalogTable(new Error("E2E refuses non-catalog data in customer.Customers"), tables), "customer.Customers")
  assert.equal(nonCatalogTable(new Error("E2E refuses non-catalog data in customer.Customers fixture-secret"), tables), undefined)
  assert.equal(nonCatalogTable(new Error("provider fixture-secret"), tables), undefined)
  assert.equal(nonCatalogTable(new Error("E2E refuses non-catalog data in unknown.Table"), tables), undefined)
})

test("accept localhost aliases only at the lane's two app ports", () => {
  assert.doesNotThrow(() => checkEnvironment({ ...safe(), MEDUSA_BACKEND_URL: "http://localhost:12030" }))
  assert.throws(() => checkEnvironment({ ...safe(), MEDUSA_BACKEND_URL: "http://localhost:9000" }))
})

test("a provider mode without credentials does not enable a provider", () => {
  assert.doesNotThrow(() => checkEnvironment({ ...safe(), OCTOPAY_MODE: "test" }))
  assert.throws(() => checkEnvironment({ ...safe(), OCTOPAY_API_KEY: "configured-key" }))
})

test("allow only the two app ports and optional lane database sockets", () => {
  assert.equal(allowedDestination("127.0.0.1", 12030), true)
  assert.equal(allowedDestination("localhost", 12031), true)
  assert.equal(allowedDestination("127.0.0.1", 5432), false)
  assert.equal(allowedDestination("127.0.0.1", 5432, true), true)
  for (const port of [80, 443, 8000, 9000, 9001, 9080, 6379, 12072]) {
    assert.equal(allowedDestination("127.0.0.1", port, true), false)
  }
  assert.equal(allowedDestination("example.com", 12030), false)
})

test("quote assertions use exact integer units including random dust", () => {
  assert.equal(exactStablecoinAmount(14900, "1", 6), "149000001")
  assert.equal(exactStablecoinAmount(9951, "9999", 6), "99519999")
  assert.throws(() => exactStablecoinAmount(14900, "0", 6))
  assert.throws(() => exactStablecoinAmount(14900, "10000", 6))
  assert.equal(cents("98.99"), 9899)
  assert.throws(() => cents(undefined))
})

test("threshold selection hits exact boundaries and respects stock", () => {
  const variants = [
    { id: "a", price_cents: 1000, available: 20 },
    { id: "b", price_cents: 900, available: 1 },
    { id: "c", price_cents: 999, available: 1 },
  ]
  const result = selectThresholdItems(variants, 9900)
  assert.equal(result.reduce((sum, item) => sum + item.quantity * variants.find((v) => v.id === item.variant_id).price_cents, 0), 9900)
  assert.throws(() => selectThresholdItems([{ id: "a", price_cents: 1000, available: 9 }], 9900), /exact subtotal/)
})

for (const [key, value] of Object.entries({
  NEXT_PUBLIC_GA4_ID: "G-TEST1234",
  NEXT_PUBLIC_CLARITY_ID: "test1234",
  NEXT_PUBLIC_META_PIXEL_ID: "123456789",
  NEXT_PUBLIC_TIKTOK_PIXEL_ID: "TEST12345",
  FINGERPRINT_ENABLED: "true",
  NEXT_PUBLIC_FINGERPRINT_ENABLED: "true",
  CONSENT_MODE: "notice",
  NEXT_PUBLIC_CONSENT_MODE: "opt-out",
})) {
  test(`refuse configured storefront tracking: ${key}`, () => {
    assert.throws(() => checkEnvironment({ ...safe(), TRACKING_ENABLED: "false", [key]: value }), /tracking/)
  })
}

test("refuse the previous lanes and all unrelated tunnel ports", () => {
  assert.throws(() => checkEnvironment({ ...safe(), DATABASE_URL: "postgres://fixture:fixture@127.0.0.1:12073/rl_e2e_checkout_tests_2" }))
  assert.throws(() => checkEnvironment({ ...safe(), REDIS_URL: "redis://127.0.0.1:12074/7" }))
  assert.throws(() => checkEnvironment({ ...safe(), DATABASE_URL: "postgres://fixture:fixture@127.0.0.1:5432/rl_e2e_checkout_tests" }))
  assert.throws(() => checkEnvironment({ ...safe(), REDIS_URL: "redis://127.0.0.1:12990/1" }))
  for (const port of [12073, 12074, 12010, 12011, 12072]) assert.equal(allowedDestination("127.0.0.1", port, true), false)
})

test("email monetary fields reject missing, duplicate and malformed totals without revealing the body", () => {
  const { mailView } = require("./safety.cjs")
  assert.equal(typeof mailView, "function", "email diagnostics must use a sanitized view")
  for (const text of ["fixture-private-marker", "Total (tax included): $1.00\nTotal (tax included): $2.00", "Total (tax included): fixture-private-marker", "Total (tax included): $1.234"]) {
    const view = mailView({ data: { text } })
    assert.equal(view.money.total_cents, null)
    assert.equal(JSON.stringify(view).includes("fixture-private-marker"), false)
  }
})

test("tax oracle reads configured rates for fixture products and shipping, without a cart total", async () => {
  const { configuredTaxProfile } = require("./safety.cjs")
  assert.equal(typeof configuredTaxProfile, "function", "tax expectations need independent configured rates")
  const tax = {
    listTaxRegions: async () => [{ provider_id: "system" }],
    getTaxLines: async (items, context) => {
      assert.deepEqual(items.map((item) => item.id), ["fixture-a", "fixture-b", "fixture-shipping"])
      assert.equal(items.some((item) => "total" in item), false)
      assert.equal(context.address.province_code, "ca")
      return [
        { line_item_id: "fixture-a", rate: 7.25 },
        { line_item_id: "fixture-b", rate: 7.25 },
        { shipping_line_id: "fixture-shipping", rate: 5 },
      ]
    },
  }
  assert.deepEqual(await configuredTaxProfile(tax, ["fixture-a", "fixture-b"], "fixture-shipping"), { itemTaxBps: 725, shippingTaxBps: 500 })
  await assert.rejects(() => configuredTaxProfile({ ...tax, listTaxRegions: async () => [{ provider_id: "external" }] },
    ["fixture-a", "fixture-b"], "fixture-shipping"), /nonlocal tax provider/)
  await assert.rejects(() => configuredTaxProfile({ ...tax, getTaxLines: async () => [{ line_item_id: "fixture-a", rate: 7.25 }] },
    ["fixture-a", "fixture-b"], "fixture-shipping"), /matching tax rates/)
})
