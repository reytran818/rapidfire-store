import { checkoutProviders } from "../checkout-providers"

const region = ["crypto_default", "cashapp_default", "system_default", "octopay_native", "unknown"]
  .map((name) => ({ id: "pp_" + name, is_enabled: true }))

it("does not start a disabled or unconfigured method even on a stale region", () => {
  expect(checkoutProviders(region, {})).toEqual([])
  expect(checkoutProviders(region, { CRYPTO_PAYMENTS_ENABLED: "true", NODE_ENV: "production", ALLOW_TEST_PAYMENT_PROVIDER: "true" })).toEqual([])
  expect(checkoutProviders(region, { OCTOPAY_SUBSTORE: "true", OCTOPAY_API_KEY: "fixture" })).toEqual([])
})

it("intersects startable methods with enabled regional providers", () => {
  const env = { CASHAPP_CASHTAG: "$fixture", ALLOW_TEST_PAYMENT_PROVIDER: "true", OCTOPAY_API_KEY: "fixture" }
  expect(checkoutProviders(region, env)).toEqual(region.slice(1, 4))
  expect(checkoutProviders([{ ...region[1], is_enabled: false }], env)).toEqual([])
})
