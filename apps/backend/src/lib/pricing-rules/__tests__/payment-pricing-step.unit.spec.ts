import { inferProviderId, linesMatch, syncPaymentMethodPricing } from "../payment-pricing-step"
import { DEFAULT_DEALS_FEES_SETTINGS, DealsFeesSettings } from "../settings"

jest.mock("@medusajs/medusa/core-flows", () => ({
  deletePaymentSessionsWorkflow: () => ({ run: jest.fn() }),
  refreshPaymentCollectionForCartWorkflow: () => ({ run: jest.fn() }),
}))

type Line = { id: string; amount: number; reference: string; reference_id: string; metadata?: Record<string, unknown> }

// A tiny cart world: the query service returns the cart, the cart module records credit line writes.
function world(opts: { cart?: Record<string, unknown>; settings?: Partial<DealsFeesSettings> } = {}) {
  const lines: Line[] = ((opts.cart?.credit_lines as Line[]) ?? []).slice()
  const writes: string[] = []
  const settings = { ...DEFAULT_DEALS_FEES_SETTINGS, crypto_discount_enabled: true, cashapp_fee_enabled: true, ...opts.settings }
  const cart = () => ({
    id: "cart_1",
    completed_at: null,
    item_total: 100,
    shipping_total: 12.99,
    payment_collection: null,
    ...opts.cart,
    credit_lines: lines,
  })
  const services: Record<string, unknown> = {
    query: { graph: async () => ({ data: [cart()] }) },
    cart: {
      createCreditLines: async (rows: Array<Omit<Line, "id"> & { amount: number }>) => {
        for (const r of rows) {
          lines.push({ id: `cl_${lines.length + 1}`, ...r } as Line)
          writes.push(`create ${r.reference} ${r.amount}`)
        }
      },
      deleteCreditLines: async (ids: string[]) => {
        for (const id of ids) {
          lines.splice(lines.findIndex((l) => l.id === id), 1)
          writes.push(`delete ${id}`)
        }
      },
    },
    deals: { getSettings: async () => settings },
  }
  const container = { resolve: (key: string) => services[key] } as never
  return { container, lines, writes }
}

describe("syncPaymentMethodPricing", () => {
  const saved = process.env.CRYPTO_PAYMENTS_ENABLED
  beforeEach(() => { process.env.CRYPTO_PAYMENTS_ENABLED = "true" })
  afterAll(() => {
    if (saved === undefined) delete process.env.CRYPTO_PAYMENTS_ENABLED
    else process.env.CRYPTO_PAYMENTS_ENABLED = saved
  })
  it("cannot apply a crypto discount while the provider is off, even if the rule was saved on", async () => {
    delete process.env.CRYPTO_PAYMENTS_ENABLED
    const w = world()
    await syncPaymentMethodPricing(w.container, "cart_1", "pp_crypto_default")
    expect(w.lines).toEqual([])
    expect(w.writes).toEqual([])
  })
  it("removes an unpaid stale crypto discount during refresh while off", async () => {
    delete process.env.CRYPTO_PAYMENTS_ENABLED
    const w = world({ cart: { credit_lines: [{ id: "cl_1", amount: 5, reference: "payment_method_discount", reference_id: "pp_crypto_default" }] } })
    await syncPaymentMethodPricing(w.container, "cart_1")
    expect(w.lines).toEqual([])
  })
  it("leaves an existing paid crypto price untouched while off", async () => {
    delete process.env.CRYPTO_PAYMENTS_ENABLED
    const w = world({ cart: {
      credit_lines: [{ id: "cl_1", amount: 3, reference: "payment_method_discount", reference_id: "pp_crypto_default" }],
      payment_collection: { id: "pc_1", payment_sessions: [{ id: "ps_1", provider_id: "pp_crypto_default", status: "pending", data: { pending_tx: "submitted" } }] },
    } })
    await syncPaymentMethodPricing(w.container, "cart_1")
    expect(w.lines.map((l) => l.amount)).toEqual([3])
    expect(w.writes).toEqual([])
  })
  it("does not remove a crypto price line under another already authorized payment while off", async () => {
    delete process.env.CRYPTO_PAYMENTS_ENABLED
    const w = world({ cart: {
      credit_lines: [{ id: "cl_1", amount: 3, reference: "payment_method_discount", reference_id: "pp_crypto_default" }],
      payment_collection: { id: "pc_1", payment_sessions: [
        { id: "ps_crypto", provider_id: "pp_crypto_default", status: "pending" },
        { id: "ps_card", provider_id: "pp_octopay_native", status: "authorized" },
      ] },
    } })
    await syncPaymentMethodPricing(w.container, "cart_1")
    expect(w.lines.map((l) => l.amount)).toEqual([3])
    expect(w.writes).toEqual([])
  })
  it("adds the Cash App fee line for the chosen provider, from the cart's own totals", async () => {
    const w = world()
    const r = await syncPaymentMethodPricing(w.container, "cart_1", "pp_cashapp_default")
    expect(r.changed).toBe(true)
    // (100 + 12.99) * 5% = 5.6495 -> 5.65
    expect(w.lines).toHaveLength(1)
    expect(w.lines[0]).toMatchObject({ reference: "payment_method_fee", amount: -5.65, reference_id: "pp_cashapp_default" })
  })

  it("is idempotent: asking again writes nothing", async () => {
    const w = world()
    await syncPaymentMethodPricing(w.container, "cart_1", "pp_crypto_default")
    const before = w.writes.length
    const again = await syncPaymentMethodPricing(w.container, "cart_1", "pp_crypto_default")
    expect(again.changed).toBe(false)
    expect(w.writes).toHaveLength(before)
  })

  it("switching provider replaces the line (discount -> fee -> none)", async () => {
    const w = world()
    await syncPaymentMethodPricing(w.container, "cart_1", "pp_crypto_default")
    expect(w.lines.map((l) => [l.reference, l.amount])).toEqual([["payment_method_discount", 5]])
    await syncPaymentMethodPricing(w.container, "cart_1", "pp_cashapp_default")
    expect(w.lines.map((l) => [l.reference, l.amount])).toEqual([["payment_method_fee", -5.65]])
    await syncPaymentMethodPricing(w.container, "cart_1", "pp_octopay_native")
    expect(w.lines).toEqual([])
  })

  it("never touches other credit lines (store credit)", async () => {
    const store: Line = { id: "cl_store", amount: 7, reference: "store-credit", reference_id: "hold_1" }
    const w = world({ cart: { credit_lines: [store] } })
    await syncPaymentMethodPricing(w.container, "cart_1", "pp_crypto_default")
    await syncPaymentMethodPricing(w.container, "cart_1", null)
    expect(w.lines).toEqual([store])
  })

  it("re-prices when the cart total moved (items changed after the method was chosen)", async () => {
    const w = world()
    await syncPaymentMethodPricing(w.container, "cart_1", "pp_crypto_default")
    const w2 = world({ cart: { item_total: 200, credit_lines: w.lines } })
    await syncPaymentMethodPricing(w2.container, "cart_1")
    expect(w2.lines.map((l) => l.amount)).toEqual([10])
  })

  it("infers the provider from the line when there is no session, and from a live session first", async () => {
    const w = world({ cart: { credit_lines: [{ id: "cl_1", amount: 5, reference: "payment_method_discount", reference_id: "pp_crypto_default" }] } })
    const r = await syncPaymentMethodPricing(w.container, "cart_1")
    expect(r.changed).toBe(false)
    const sessionWins = world({
      cart: {
        credit_lines: [{ id: "cl_1", amount: 5, reference: "payment_method_discount", reference_id: "pp_crypto_default" }],
        payment_collection: { id: "pc_1", payment_sessions: [{ id: "ps_1", provider_id: "pp_cashapp_default", status: "pending" }] },
      },
    })
    await syncPaymentMethodPricing(sessionWins.container, "cart_1")
    expect(sessionWins.lines.map((l) => l.reference)).toEqual(["payment_method_fee"])
  })

  it("does nothing for a completed cart and nothing while the rules are OFF", async () => {
    const done = world({ cart: { completed_at: new Date() } })
    expect((await syncPaymentMethodPricing(done.container, "cart_1", "pp_crypto_default")).changed).toBe(false)
    const off = world({ settings: { crypto_discount_enabled: false, cashapp_fee_enabled: false } })
    await syncPaymentMethodPricing(off.container, "cart_1", "pp_crypto_default")
    await syncPaymentMethodPricing(off.container, "cart_1", "pp_cashapp_default")
    expect(off.writes).toEqual([])
  })
})

describe("helpers", () => {
  it("inferProviderId ignores canceled sessions", () => {
    expect(
      inferProviderId({
        id: "c",
        payment_collection: { id: "p", payment_sessions: [{ id: "s", provider_id: "pp_crypto_default", status: "canceled" }] },
      })
    ).toBeNull()
  })
  it("linesMatch compares kind, provider and amount", () => {
    const applied = [{ kind: "fee" as const, provider_id: "pp_cashapp_default", amount_cents: 565, percent: 5, label: "x" }]
    const expected = { kind: "fee" as const, provider_id: "pp_cashapp_default", amount_cents: 565, percent: 5, base_cents: 11299, label: "x" }
    expect(linesMatch(applied, expected)).toBe(true)
    expect(linesMatch(applied, { ...expected, amount_cents: 566 })).toBe(false)
    expect(linesMatch([], null)).toBe(true)
    expect(linesMatch(applied, null)).toBe(false)
  })
})
