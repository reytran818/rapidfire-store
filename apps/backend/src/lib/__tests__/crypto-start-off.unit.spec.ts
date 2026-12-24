import { guardCryptoRequote, guardNewPaymentSession } from "../pricing-rules/pre-money"
import { applyPaymentMethodPricing } from "../pricing-rules/payment-method-switch"
import { GET as optionsRoute } from "../../api/store/crypto/options/route"
import { POST as selectRoute } from "../../api/store/crypto/payment-sessions/[id]/select/route"
import { GET as pricingRules } from "../../api/store/deals-fees/rules/route"

const saved = process.env.CRYPTO_PAYMENTS_ENABLED
beforeEach(() => { delete process.env.CRYPTO_PAYMENTS_ENABLED })
afterAll(() => {
  if (saved === undefined) delete process.env.CRYPTO_PAYMENTS_ENABLED
  else process.env.CRYPTO_PAYMENTS_ENABLED = saved
})
const unused = { resolve: () => { throw new Error("Admission should refuse before reading or changing a cart") } }

it.each([guardNewPaymentSession, guardCryptoRequote])("refuses crypto start middleware even without a cart", async (guard) => {
  const next = jest.fn()
  await guard({ body: { provider_id: "pp_crypto_default" }, params: { id: "missing" }, scope: { resolve: () => ({ graph: unused.resolve }) } } as never, {} as never, next)
  expect(next).toHaveBeenCalledTimes(1)
  expect(next.mock.calls[0][0]?.message).toBe("Crypto payments are not available. Please choose another payment method.")
})
it("refuses payment-pricing for crypto before deleting other sessions", async () => {
  await expect(applyPaymentMethodPricing(unused as never, "cart_1", "pp_crypto_default")).rejects.toThrow("Crypto payments are not available")
})
it("refuses direct crypto quote refresh while off", async () => {
  await expect(selectRoute({ body: {}, scope: unused } as never, {} as never)).rejects.toThrow("Crypto payments are not available")
})
it("advertises no crypto coin options while off", async () => {
  const json = jest.fn()
  await optionsRoute({} as never, { json } as never)
  expect(json).toHaveBeenCalledWith({ options: [] })
})
it("does not advertise a crypto discount even when the saved rule is on", async () => {
  const json = jest.fn()
  await pricingRules({ scope: { resolve: () => ({ getSettings: async () => ({ crypto_discount_enabled: true, crypto_discount_percent: 5 }) }) } } as never, { json } as never)
  expect(json.mock.calls[0][0].rules.crypto_discount_percent).toBeNull()
})
