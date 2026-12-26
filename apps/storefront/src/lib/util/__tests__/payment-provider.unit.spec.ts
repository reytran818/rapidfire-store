import { MAIN_STORE, isCashAppProvider, isCrypto, isManual, isOctoPayProvider, isOrderedFirst, isStripeLike } from "../payment-provider"

it.each([
  ["pp_cashapp_default", isCashAppProvider],
  ["pp_crypto_default", isCrypto],
  ["pp_system_default", isManual],
  ["pp_octopay_native", isOctoPayProvider],
  [MAIN_STORE, isOctoPayProvider],
  ["pp_stripe_stripe", isStripeLike],
  ["pp_medusa-payments_default", isStripeLike],
])("%s is one kind of payment and no other", (id, kind) => {
  expect([isCashAppProvider, isCrypto, isManual, isOctoPayProvider, isStripeLike].filter((is) => is(id))).toEqual([kind])
})

it("places the order at once only when nothing has to be paid in the checkout", () => {
  expect(["pp_cashapp_default", "pp_system_default", "pp_crypto_default", "pp_octopay_native", MAIN_STORE, "pp_stripe_stripe", "", null].filter(isOrderedFirst))
    .toEqual(["pp_cashapp_default", "pp_system_default"])
})
