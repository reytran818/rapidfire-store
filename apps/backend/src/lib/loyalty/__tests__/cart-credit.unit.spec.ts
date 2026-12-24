import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { getCartCreditState, removeStoreCredit, settleStoreCredit } from "../cart-credit"
import { DEFAULT_LOYALTY_SETTINGS, resolveSettings } from "../../../modules/loyalty/lib/settings"

let cart: Record<string, any>
const remove = jest.fn(async ({ input }: any) => {
  cart.credit_lines = cart.credit_lines.filter((l: any) => !input.id.includes(l.id))
  cart.total = 100
})
const refresh = jest.fn(async () => undefined)
const transfer = jest.fn(async ({ input }: any) => {
  cart.customer_id = input.customer_id
  cart.email = "claimer@example.com"
})
jest.mock("@medusajs/medusa/core-flows", () => ({
  transferCartCustomerWorkflow: () => ({ run: transfer }),
  deleteCartCreditLinesWorkflow: () => ({ run: remove }),
  refreshPaymentCollectionForCartWorkflow: () => ({ run: refresh }),
}))

function setup(paid = false, foreign = false) {
  cart = {
    id: "cart_1", customer_id: "cus_1", total: 60, item_subtotal: 100,
    credit_lines: [{ id: "credit_1", reference: "store-credit", reference_id: "hold_1", amount: 40 }],
    payment_collection: { id: "paycol_1", payment_sessions: paid ? [{ provider_id: "pp_card_default", status: "authorized" }] : [] },
  }
  const release = jest.fn(async () => true)
  const service = {
    getSettings: async () => resolveSettings({ ...DEFAULT_LOYALTY_SETTINGS, program_enabled: false }),
    listLoyaltyAccounts: async () => [{ id: "acc_1", customer_id: "cus_1" }],
    listLoyaltyHolds: async () => [{ id: "hold_1", cart_id: "cart_1", account_id: foreign ? "acc_other" : "acc_1", customer_id: foreign ? "cus_other" : "cus_1", amount_cents: 4000 }],
    availableForCart: async () => ({ available_cents: 4000, balance_cents: 4000, clawback_cents: 0 }),
    summarize: async () => ({ store_credit_cents: 4000 }),
    releaseHold: release,
  }
  const scope = { resolve: (key: string) => {
    if (key === "loyalty") return service
    if (key === ContainerRegistrationKeys.QUERY) return { graph: async () => ({ data: [cart] }) }
    throw new Error(`Missing ${key}`)
  } }
  return { scope, release }
}

beforeEach(() => { remove.mockClear(); refresh.mockClear(); transfer.mockClear() })

function guestCart(sessions: any[] = []) {
  cart = {
    id: "cart_1", customer_id: null, email: "guest@example.com", total: 100, item_subtotal: 100, credit_lines: [],
    payment_collection: { id: "paycol_1", payment_sessions: sessions },
  }
}
const lockedCrypto = [{ provider_id: "pp_crypto_default", status: "pending", data: { tx: { hash: "0xabc" } } }]

it("never transfers a cart on a read, even an unlocked guest cart", async () => {
  const { scope } = setup()
  guestCart()
  const state = await getCartCreditState(scope as never, "cart_1", "cus_1")
  expect(transfer).not.toHaveBeenCalled()
  expect(cart.customer_id).toBeNull()
  expect(state.signed_in).toBe(false)
})

it("does not transfer a crypto-locked guest cart on a read or on a write, and keeps its email", async () => {
  const { scope } = setup()
  guestCart(lockedCrypto)
  await getCartCreditState(scope as never, "cart_1", "cus_1")
  await expect(removeStoreCredit(scope as never, { cartId: "cart_1", customerId: "cus_1" })).rejects.toMatchObject({ type: "not_allowed", message: expect.stringContaining("being confirmed") })
  expect(transfer).not.toHaveBeenCalled()
  expect(cart.customer_id).toBeNull()
  expect(cart.email).toBe("guest@example.com")
})

it("still claims an unlocked guest cart on the write path", async () => {
  const { scope } = setup()
  guestCart()
  await removeStoreCredit(scope as never, { cartId: "cart_1", customerId: "cus_1" })
  expect(transfer).toHaveBeenCalledTimes(1)
  expect(cart.customer_id).toBe("cus_1")
})

it("answers a foreign cart exactly like a missing cart, with no earn preview", async () => {
  const { scope } = setup()
  service(scope).getSettings = async () => resolveSettings({ ...DEFAULT_LOYALTY_SETTINGS, program_enabled: true })
  cart.customer_id = "cus_other"
  const foreign = await getCartCreditState(scope as never, "cart_1", "cus_1").catch((e) => e)
  cart = undefined as never
  const missingScope = { resolve: (k: string) => (k === ContainerRegistrationKeys.QUERY ? { graph: async () => ({ data: [] }) } : scope.resolve(k)) }
  const missing = await getCartCreditState(missingScope as never, "cart_x", "cus_1").catch((e) => e)
  expect(foreign).toBeInstanceOf(Error)
  expect({ type: foreign.type, message: foreign.message }).toEqual({ type: missing.type, message: missing.message })
  expect(foreign.type).toBe("not_found")
})
function service(scope: { resolve: (k: string) => unknown }) { return scope.resolve("loyalty") as any }

it("reports a repair when reading removes disabled credit and refreshes payment totals", async () => {
  const { scope } = setup()
  expect(await getCartCreditState(scope as never, "cart_1", "cus_1")).toMatchObject({ cart_repaired: true, applied_cents: 0 })
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(await getCartCreditState(scope as never, "cart_1", "cus_1")).toMatchObject({ cart_repaired: false })
})

it("does not remove recorded credit from an authorized payment on read or settle", async () => {
  const { scope } = setup(true)
  expect(await getCartCreditState(scope as never, "cart_1", "cus_1")).toMatchObject({ cart_repaired: false, applied_cents: 4000 })
  await settleStoreCredit(scope as never, "cart_1")
  expect(remove).not.toHaveBeenCalled()
  expect(refresh).not.toHaveBeenCalled()
})

it("clears inherited credit and releases foreign ownership before it can be reserved anew", async () => {
  const { scope, release } = setup(false, true)
  await getCartCreditState(scope as never, "cart_1", "cus_1")
  expect(remove).toHaveBeenCalledTimes(1)
  expect(release).toHaveBeenCalledWith("cart_1")
})


it("uses tax-exclusive item discounts for the credit cap and earning preview", async () => {
  const { scope } = setup()
  const service = scope.resolve("loyalty") as any
  service.getSettings = async () => resolveSettings({ ...DEFAULT_LOYALTY_SETTINGS, program_enabled: true })
  service.availableForCart = async () => ({ available_cents: 10000, balance_cents: 10000, clawback_cents: 0 })
  cart.credit_lines = []
  cart.total = 88
  cart.items = [{ discount_subtotal: 20 }]
  cart.item_discount_total = 22
  expect(await getCartCreditState(scope as never, "cart_1", "cus_1")).toMatchObject({ max_cents: 8000, earn_cents: 120 })
})
