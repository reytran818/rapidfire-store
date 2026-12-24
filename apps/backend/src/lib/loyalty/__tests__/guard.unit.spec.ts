import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { LOYALTY_MODULE } from "../../../modules/loyalty"
import { DEFAULT_LOYALTY_SETTINGS, resolveSettings } from "../../../modules/loyalty/lib/settings"
import { assertStoreCreditValid } from "../guard"

// The checkout guard: store credit on a cart completes only while it is reserved for this customer and within the cap.
type Row = Record<string, any>

function build(cart: Row | null, opts: { enabled?: boolean; balance?: number; reservedElsewhere?: number; holds?: Row[]; clawback?: number } = {}) {
  const balance = opts.balance ?? 5000
  const reserve = jest.fn(async (input: Row) => {
    if (balance - (opts.reservedElsewhere ?? 0) < input.amount_cents) throw new Error("Not enough store credit available")
    return { id: input.hold_id ?? "loyhld_new", ...input }
  })
  const service = {
    getSettings: async () => resolveSettings({ ...DEFAULT_LOYALTY_SETTINGS, program_enabled: opts.enabled ?? true }),
    listLoyaltyAccounts: async () => [{ id: "acc_1", customer_id: "cus_1" }],
    availableForCart: async () => ({
      available_cents: Math.max(0, balance - (opts.reservedElsewhere ?? 0)),
      clawback_cents: opts.clawback ?? 0,
      balance_cents: balance,
    }),
    listLoyaltyHolds: async () => opts.holds ?? [{ id: "loyhld_1", cart_id: "cart_1", account_id: "acc_1", customer_id: "cus_1", amount_cents: 3000, status: "active" }],
    reserveHold: jest.fn(async (input: Row) => {
      if (input.preserve_terms) return { id: input.hold_id, ...input }
      return reserve(input)
    }),
  }
  const container = {
    resolve: (key: string) => {
      if (key === LOYALTY_MODULE) return service
      if (key === ContainerRegistrationKeys.QUERY) return { graph: async () => ({ data: cart ? [cart] : [] }) }
      throw new Error(`Could not resolve ${key}`)
    },
  }
  return { container, reserve }
}

// $64 items, $12.99 shipping, $30 store credit applied: total 46.99
const cart = (patch: Row = {}): Row => ({
  id: "cart_1",
  customer_id: "cus_1",
  completed_at: null,
  total: 46.99,
  item_subtotal: 64,
  item_discount_total: 0,
  credit_lines: [{ id: "cacl_1", amount: 30, reference: "store-credit", reference_id: "loyhld_1" }],
  payment_collection: null,
  ...patch,
})

const run = (c: ReturnType<typeof build>) => assertStoreCreditValid(c.container as never, "cart_1")

describe("assertStoreCreditValid", () => {
  it("passes a cart with no credit line without touching the loyalty service", async () => {
    await expect(run(build(cart({ credit_lines: [] })))).resolves.toBeUndefined()
  })

  it("passes a valid, reserved credit", async () => {
    const c = build(cart())
    await expect(run(c)).resolves.toBeUndefined()
    expect(c.reserve).toHaveBeenCalled()
  })

  it("ignores other credit lines (the payment-method discount or fee)", async () => {
    const c = build(cart({ credit_lines: [...cart().credit_lines, { id: "cacl_2", amount: -3.2, reference: "payment_method_fee" }] }))
    await expect(run(c)).resolves.toBeUndefined()
  })

  it("refuses while the programme is off", async () => {
    await expect(run(build(cart(), { enabled: false }))).rejects.toThrow("Store credit is not available right now. Please remove it from your cart and try again.")
  })

  it("refuses a cart with no customer", async () => {
    await expect(run(build(cart({ customer_id: null })))).rejects.toThrow("Your store credit no longer fits this order. Please review it in your cart and try again.")
  })

  it("refuses credit above today's cap (items were removed: $30 of a $40 bag, minimum $50)", async () => {
    await expect(run(build(cart({ item_subtotal: 40, total: 22.99 })))).rejects.toThrow("Your store credit no longer fits this order. Please review it in your cart and try again.")
  })

  it("refuses when the credit would cover the whole payable amount", async () => {
    // items $30 total before credit $42.99... but credit $42.50 leaves $0.49 < the $1.00 minimum cash due
    await expect(
      run(build(cart({ item_subtotal: 60, total: 0.49, credit_lines: [{ id: "c", amount: 42.5, reference: "store-credit" }] }), { balance: 9000 }))
    ).rejects.toThrow("Your store credit no longer fits this order. Please review it in your cart and try again.")
  })

  it("refuses when the account owes a clawback", async () => {
    await expect(run(build(cart(), { clawback: 100 }))).rejects.toThrow("Your store credit no longer fits this order. Please review it in your cart and try again.")
  })

  it("re-reserves a lapsed hold atomically, and refuses when the credit was spent elsewhere", async () => {
    const lapsed = build(cart(), { holds: [{ id: "loyhld_1", cart_id: "cart_1", account_id: "acc_1", customer_id: "cus_1", amount_cents: 3000, status: "released" }] })
    await expect(run(lapsed)).resolves.toBeUndefined()
    expect(lapsed.reserve).toHaveBeenCalledWith(expect.objectContaining({ cart_id: "cart_1", customer_id: "cus_1", amount_cents: 3000 }))

    const spent = build(cart(), { holds: [], balance: 3500, reservedElsewhere: 1000 })
    await expect(run(spent)).rejects.toThrow("Your store credit no longer fits this order. Please review it in your cart and try again.")
  })

  it("refuses a missing recorded hold instead of inventing its reference", async () => {
    await expect(run(build(cart(), { holds: [] }))).rejects.toThrow("Your store credit no longer fits this order. Please review it in your cart and try again.")
  })

  it("does not accept another customer's reservation", async () => {
    const foreign = build(cart(), { holds: [{ id: "h", cart_id: "cart_1", account_id: "acc_1", customer_id: "cus_other", amount_cents: 3000, status: "active" }] })
    await expect(run(foreign)).rejects.toThrow("Your store credit no longer fits this order. Please review it in your cart and try again.")
  })

  it.each(["verified", "submitted", "authorized", "captured"])("preserves recorded credit after %s payment despite disabled rewards and shortfall", async (state) => {
    const session = state === "authorized" || state === "captured"
      ? { provider_id: "pp_card_default", status: state }
      : { provider_id: "pp_crypto_default", status: "pending", data: state === "verified" ? { verification: {} } : { pending_tx: "test-hash" } }
    const c = build(cart({ payment_collection: { payment_sessions: [session] } }), { enabled: false, balance: 0, clawback: 500 })
    await expect(run(c)).resolves.toBeUndefined()
  })

  it("preserves recorded credit at card completion after rewards switch off, while pre-payment still refuses", async () => {
    const c = build(cart({ payment_collection: { payment_sessions: [{ provider_id: "pp_octopay_native", status: "pending" }] } }), { enabled: false, balance: 0, clawback: 500 })
    await expect(assertStoreCreditValid(c.container as never, "cart_1", { phase: "completion" })).resolves.toBeUndefined()
    await expect(run(c)).rejects.toThrow("Store credit is not available")
  })

  it("does not read live settings or balance for an already paid redemption", async () => {
    const c = build(cart({ payment_collection: { payment_sessions: [{ provider_id: "pp_crypto_default", data: { verification: {} } }] } }))
    const service = c.container.resolve(LOYALTY_MODULE) as any
    service.getSettings = async () => { throw new Error("live settings unavailable") }
    service.availableForCart = async () => { throw new Error("balance unavailable") }
    await expect(run(c)).resolves.toBeUndefined()
  })

  it("paid credit still rejects mismatched recorded hold terms", async () => {
    const c = build(cart({ payment_collection: { payment_sessions: [{ provider_id: "pp_crypto_default", data: { verification: {} } }] } }), { enabled: false, holds: [{ id: "foreign", cart_id: "cart_1", account_id: "acc_1", customer_id: "cus_1", amount_cents: 1000 }] })
    await expect(run(c)).rejects.toThrow("Your store credit no longer fits this order. Please review it in your cart and try again.")
  })

  it("does not swallow a failure to read the cart (fail closed)", async () => {
    const c = build(cart())
    const resolve = c.container.resolve
    c.container.resolve = (key: string) =>
      key === ContainerRegistrationKeys.QUERY ? { graph: async () => { throw new Error("db down") } } : resolve(key)
    await expect(run(c)).rejects.toThrow(/db down/)
  })
})


it("replays a completed cart after its hold was consumed without renewing credit", async () => {
  const c = build(cart({ completed_at: "2026-10-11T12:00:00Z" }), { enabled: false, balance: 0, holds: [] })
  const service = c.container.resolve(LOYALTY_MODULE) as any
  service.getSettings = jest.fn(async () => { throw new Error("must not revalidate a completed cart") })
  await expect(run(c)).resolves.toBeUndefined()
  expect(service.getSettings).not.toHaveBeenCalled()
  expect(service.reserveHold).not.toHaveBeenCalled()
})
