import { createAgeVerification } from "../age-verification"
import { runCheckoutGuards } from "../checkout-validation"
import { isCryptoPaymentsEnabled } from "../crypto-payments"

const saved = { ...process.env }
const secret = "crypto-off-switch-test-secret"
const session = (data: Record<string, unknown> = {}, status = "pending", provider_id = "pp_crypto_default") => ({ provider_id, status, data })
const cart = (sessions: ReturnType<typeof session>[], completed_at?: string) => ({
  id: "cart_crypto_switch",
  completed_at,
  metadata: { age_verification: createAgeVerification("cart_crypto_switch", new Date(), secret) },
  payment_collection: { payment_sessions: sessions },
})

beforeEach(() => {
  process.env = { ...saved, AGE_VERIFICATION_SECRET: secret }
  delete process.env.CRYPTO_PAYMENTS_ENABLED
})
afterAll(() => { process.env = saved })

it.each([undefined, "", "false", "TRUE", "True", "1", "yes", " true", "true "])("denies crypto for flag %s", (value) => {
  expect(isCryptoPaymentsEnabled({ CRYPTO_PAYMENTS_ENABLED: value })).toBe(false)
})
it("allows only exact true, including production", () => {
  expect(isCryptoPaymentsEnabled({ CRYPTO_PAYMENTS_ENABLED: "true", NODE_ENV: "production" })).toBe(true)
})
it("refuses completion of an unpaid selected crypto session while off", () => {
  expect(() => runCheckoutGuards(cart([session()]))).toThrow(expect.objectContaining({
    code: "shopper_refusal",
    message: "Crypto payments are not available. Please choose another payment method.",
  }))
})
it("allows existing crypto completion when explicitly on", () => {
  process.env.CRYPTO_PAYMENTS_ENABLED = "true"
  expect(() => runCheckoutGuards(cart([session()]))).not.toThrow()
})
it.each([{ pending_tx: "submitted" }, { tx: { hash: "mined" } }, { verification: { sig: "recorded" } }])("keeps today's completion handling for a held crypto transfer: %j", (data) => {
  expect(() => runCheckoutGuards(cart([session(data)]))).not.toThrow()
})
it.each(["authorized", "captured"])("does not refuse an already %s crypto session", (status) => {
  expect(() => runCheckoutGuards(cart([session({}, status)]))).not.toThrow()
})
it.each(["error", "canceled", "expired"])("ignores a stale %s crypto session before the selected card", (status) => {
  expect(() => runCheckoutGuards(cart([session({}, status), session({}, "pending", "pp_octopay_native")]))).not.toThrow()
})
it("follows the first processable session, without letting a stale later crypto option block a card", () => {
  expect(() => runCheckoutGuards(cart([session({}, "pending", "pp_octopay_native"), session()]))).not.toThrow()
  expect(() => runCheckoutGuards(cart([session(), session({}, "pending", "pp_octopay_native")]))).toThrow("Crypto payments are not available")
})
it("does not let a failed stale transfer waive the selected unpaid crypto refusal", () => {
  expect(() => runCheckoutGuards(cart([session({ tx: "old" }, "error"), session()]))).toThrow("Crypto payments are not available")
})
it("keeps a replay of a completed cart usable", () => {
  expect(() => runCheckoutGuards(cart([session()], "2026-11-17T00:00:00Z"))).not.toThrow()
})
it("does not add a refusal to a cart with an already authorized card session", () => {
  expect(() => runCheckoutGuards(cart([session(), session({}, "authorized", "pp_octopay_native")]))).not.toThrow()
})
