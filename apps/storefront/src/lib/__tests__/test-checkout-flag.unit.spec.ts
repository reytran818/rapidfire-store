jest.mock("@octopay/medusa-storefront", () => ({ isOctoPayProvider: (id?: string | null) => !!id?.startsWith("pp_octopay") }))

import { isSelectablePaymentProvider } from "../constants"
// constants re-exports the card plugin's storefront kit, which ships untranspiled ESM.
jest.mock("@octopay/medusa-storefront", () => ({
  isOctoPayProvider: (id?: string | null) => !!id?.startsWith("pp_octopay"),
}))


const env = process.env as Record<string, string | undefined>
const saved = { node: env.NODE_ENV, flag: env.NEXT_PUBLIC_TEST_CHECKOUT }
afterEach(() => {
  env.NODE_ENV = saved.node
  if (saved.flag === undefined) delete env.NEXT_PUBLIC_TEST_CHECKOUT
  else env.NEXT_PUBLIC_TEST_CHECKOUT = saved.flag
})

it.each([
  ["production", undefined, false],
  ["production", "false", false],
  ["production", "1", false],
  ["production", "true", true],
  ["development", undefined, true],
] as const)("system test payment with NODE_ENV=%s and flag %s is selectable=%s", (node, flag, selectable) => {
  env.NODE_ENV = node
  if (flag === undefined) delete env.NEXT_PUBLIC_TEST_CHECKOUT
  else env.NEXT_PUBLIC_TEST_CHECKOUT = flag
  expect(isSelectablePaymentProvider("pp_system_default")).toBe(selectable)
})

it("the flag never changes other providers", () => {
  env.NODE_ENV = "production"
  env.NEXT_PUBLIC_TEST_CHECKOUT = "true"
  expect(isSelectablePaymentProvider("pp_octopay-external-paid_external")).toBe(false)
  expect(isSelectablePaymentProvider("pp_octopay_native")).toBe(true)
})
