import { hasFollowUpPaymentStep } from "../constants"
// constants re-exports the card plugin's storefront kit, which ships untranspiled ESM.
jest.mock("@octopay/medusa-storefront", () => ({
  isOctoPayProvider: (id?: string | null) => !!id?.startsWith("pp_octopay"),
}))


it.each([
  ["pp_system_default", false],
  [undefined, false],
  ["", false],
  ["pp_octopay_native", true],
  ["pp_cashapp_default", true],
  ["pp_crypto_default", true],
  ["pp_stripe_stripe", true],
] as const)("%s has a later payment step: %s", (provider, expected) => {
  expect(hasFollowUpPaymentStep(provider)).toBe(expected)
})
