import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { CART_SETTLE_STEPS } from "../../cart-settle"
import { assertDealsAndFeesRules } from "../guard"
import { DEFAULT_DEALS_FEES_SETTINGS } from "../settings"
import { expectedShippingCents, loadTierPrices, settleShippingTier, shippingTierMismatches, type TierPrice } from "../shipping-tier"

const rule = (operator: string, value: number) => ({ attribute: "item_total", operator, value })
const PRICES: TierPrice[] = [
  { currency_code: "usd", amount: 12.99, price_rules: [rule("lt", 99)] },
  { currency_code: "usd", amount: 3.99, price_rules: [rule("gte", 99), rule("lt", 149)] },
  { currency_code: "usd", amount: 0, price_rules: [rule("gte", 149)] },
]

describe("expectedShippingCents", () => {
  it.each([
    [9899, 1299],
    [9900, 399],
    [14899, 399],
    [14900, 0],
  ])("item total %i cents gives %i", (total, fee) => {
    expect(expectedShippingCents(PRICES, "usd", total)).toBe(fee)
  })

  it("cannot judge an unknown rule or no match", () => {
    expect(expectedShippingCents([{ currency_code: "usd", amount: 1, price_rules: [{ attribute: "region_id", operator: "eq", value: "x" }] }], "usd", 100)).toBeNull()
    expect(expectedShippingCents([], "usd", 100)).toBeNull()
  })
})

describe("the audit sequence: $100 at 20% off, then add $85", () => {
  it("stale shipping (free, priced from $165) is a mismatch against the settled $148", () => {
    const prices = new Map([["so_1", PRICES]])
    const m = shippingTierMismatches([{ id: "sm_1", amount: 0, shipping_option_id: "so_1" }], prices, "usd", 14800)
    expect(m).toEqual([{ id: "sm_1", storedCents: 0, expectedCents: 399 }])
    expect(shippingTierMismatches([{ id: "sm_1", amount: 3.99, shipping_option_id: "so_1" }], prices, "usd", 14800)).toEqual([])
  })
})

function harness(cart: Record<string, unknown>, prices: TierPrice[] = PRICES) {
  const rederive = jest.fn(async (_container: unknown, _cartId: string) => undefined)
  const updateShippingMethods = jest.fn(async () => [])
  const services: Record<string, unknown> = {
    [ContainerRegistrationKeys.QUERY]: {
      graph: async ({ entity }: { entity: string }) =>
        entity === "cart" ? { data: [cart] } : { data: [{ id: "so_1", prices }] },
    },
    [Modules.CART]: { updateShippingMethods },
    deals: { getSettings: async () => DEFAULT_DEALS_FEES_SETTINGS, listDeals: async () => [] },
  }
  return { container: { resolve: (k: string) => services[k] } as never, updateShippingMethods, rederive }
}

describe("settleShippingTier", () => {
  const base = { id: "cart_1", currency_code: "usd", item_total: 148, shipping_methods: [{ id: "sm_1", amount: 0, shipping_option_id: "so_1" }] }

  it("re-prices the method once from the settled item total", async () => {
    const h = harness(base)
    await expect(settleShippingTier(h.container, "cart_1", h.rederive)).resolves.toBe(1)
    expect(h.updateShippingMethods).toHaveBeenCalledWith([{ id: "sm_1", amount: 3.99 }])
  })

  it("writes nothing when the price already matches, or the cart is completed", async () => {
    const ok = harness({ ...base, shipping_methods: [{ id: "sm_1", amount: 3.99, shipping_option_id: "so_1" }] })
    await expect(settleShippingTier(ok.container, "cart_1")).resolves.toBe(0)
    const done = harness({ ...base, completed_at: new Date() })
    await expect(settleShippingTier(done.container, "cart_1")).resolves.toBe(0)
    expect(ok.updateShippingMethods).not.toHaveBeenCalled()
    expect(done.updateShippingMethods).not.toHaveBeenCalled()
  })

  it("sits after promotion caps and before the payment-method line and store credit", () => {
    const names = CART_SETTLE_STEPS.map((s) => s.name)
    expect(names.indexOf("shipping-tier")).toBe(names.indexOf("promotion-caps") + 1)
    expect(names.indexOf("shipping-tier")).toBeLessThan(names.indexOf("payment-method-pricing"))
    expect(names.indexOf("shipping-tier")).toBeLessThan(names.indexOf("store-credit"))
  })
})

describe("settleShippingTier re-derives shipping promotions", () => {
  const sm = (amount: number, adjustments: Array<{ amount: number }> = []) => [{ id: "sm_1", amount, shipping_option_id: "so_1", adjustments }]
  const cart = (item_total: number, amount: number, adjustments: Array<{ amount: number }> = []) => ({
    id: "cart_1", currency_code: "usd", item_total, promotions: [{ code: "FIRE20" }], shipping_methods: sm(amount, adjustments),
  })

  it("sequence 1: code removed across the $149 tier, the $3.99 first-order adjustment is re-derived against $0", async () => {
    const h = harness(cart(150, 3.99, [{ amount: 3.99 }]))
    await settleShippingTier(h.container, "cart_1", h.rederive)
    expect(h.updateShippingMethods).toHaveBeenCalledWith([{ id: "sm_1", amount: 0 }])
    expect(h.rederive).toHaveBeenCalledTimes(1)
    expect(h.rederive).toHaveBeenCalledWith(h.container, "cart_1")
  })

  it("sequence 2: code applied across the tier, shipping goes $0 to $3.99 and promotions are re-run once", async () => {
    const h = harness(cart(120, 0, [{ amount: 0 }]))
    await settleShippingTier(h.container, "cart_1", h.rederive)
    expect(h.updateShippingMethods).toHaveBeenCalledWith([{ id: "sm_1", amount: 3.99 }])
    expect(h.rederive).toHaveBeenCalledTimes(1)
  })

  it("re-runs for an adjustment above the amount even when the tier already matches", async () => {
    const h = harness(cart(150, 0, [{ amount: 3.99 }]))
    await settleShippingTier(h.container, "cart_1", h.rederive)
    expect(h.updateShippingMethods).not.toHaveBeenCalled()
    expect(h.rederive).toHaveBeenCalledTimes(1)
  })

  it("does nothing when amount and adjustments are consistent and no code is applied", async () => {
    const h = harness({ ...cart(120, 3.99, [{ amount: 3.99 }]), promotions: [] })
    await settleShippingTier(h.container, "cart_1", h.rederive)
    expect(h.rederive).not.toHaveBeenCalled()
  })

  it("a cart at the right tier with a 100%-off shipping code and no adjustment is re-derived on the next settle", async () => {
    const h = harness({ ...cart(85, 12.99), promotions: [{ code: "SHIPFREE" }] })
    await settleShippingTier(h.container, "cart_1", h.rederive)
    expect(h.updateShippingMethods).not.toHaveBeenCalled()
    expect(h.rederive).toHaveBeenCalledTimes(1)
  })

  it("rederive throws after the amount was written: the amount is restored and the error rethrown", async () => {
    const h = harness(cart(85, 0))
    h.rederive.mockRejectedValueOnce(new Error("compute failed"))
    await expect(settleShippingTier(h.container, "cart_1", h.rederive)).rejects.toThrow("compute failed")
    expect(h.updateShippingMethods).toHaveBeenNthCalledWith(1, [{ id: "sm_1", amount: 12.99 }])
    expect(h.updateShippingMethods).toHaveBeenNthCalledWith(2, [{ id: "sm_1", amount: 0 }])
  })

  it("tier boundary floors to the cent: 98.996 is under $99", async () => {
    const h = harness({ ...cart(98.996, 3.99), promotions: [] })
    await expect(settleShippingTier(h.container, "cart_1", h.rederive)).resolves.toBe(1)
    expect(h.updateShippingMethods).toHaveBeenCalledWith([{ id: "sm_1", amount: 12.99 }])
    const exact = harness({ ...cart(99.99, 3.99), promotions: [] })
    await expect(settleShippingTier(exact.container, "cart_1", exact.rederive)).resolves.toBe(0)
  })
})

describe("assertDealsAndFeesRules: shipping adjustments never exceed the amount", () => {
  const cart = (adjustments: Array<{ amount: number }>, sessions: unknown[] = []) => ({
    id: "cart_1", total: 148, currency_code: "usd", item_total: 148, item_subtotal: 148, shipping_total: 3.99, credit_lines: [], items: [],
    shipping_methods: [{ id: "sm_1", amount: 3.99, shipping_option_id: "so_1", adjustments }],
    payment_collection: { payment_sessions: sessions },
  })
  const services = (warn = jest.fn()) => ({
    [ContainerRegistrationKeys.LOGGER]: { warn },
    [ContainerRegistrationKeys.QUERY]: { graph: async () => ({ data: [{ id: "so_1", prices: PRICES }] }) },
    deals: { getSettings: async () => DEFAULT_DEALS_FEES_SETTINGS, listDeals: async () => [] },
  })
  const wrap = (s: Record<string, unknown>) => ({ resolve: (k: string) => s[k] }) as never

  it("refuses adjustments above the amount while unpaid", async () => {
    await expect(assertDealsAndFeesRules(wrap(services()), cart([{ amount: 5 }]) as never)).rejects.toThrow("Shipping changed")
  })

  it("only logs once money has moved, and completes at the recorded price", async () => {
    const paid = [{ provider_id: "pp_cashapp_default", status: "authorized", amount: 148 }]
    const warn = jest.fn()
    await expect(assertDealsAndFeesRules(wrap(services(warn)), cart([{ amount: 5 }], paid) as never)).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("shipping adjustments above the shipping amount after money moved on cart cart_1"))
  })

  it("accepts adjustments equal to the amount", async () => {
    const c = { ...cart([{ amount: 3.99 }]), shipping_total: 0, total: 148 }
    await expect(assertDealsAndFeesRules(wrap(services()), c as never)).resolves.toBeUndefined()
  })
})

describe("assertDealsAndFeesRules: shipping tier", () => {
  const cart = (amount: number) => ({
    id: "cart_1",
    total: 148 + amount,
    currency_code: "usd",
    item_total: 148,
    item_subtotal: 148,
    shipping_total: amount,
    credit_lines: [],
    items: [],
    shipping_methods: [{ id: "sm_1", amount, shipping_option_id: "so_1", adjustments: [] }],
    payment_collection: { payment_sessions: [] as never[] },
  })

  it("refuses a stored price that disagrees with the tier while unpaid", async () => {
    const h = harness({})
    await expect(assertDealsAndFeesRules(h.container, cart(0))).rejects.toThrow("Shipping changed")
    await expect(assertDealsAndFeesRules(h.container, cart(3.99))).resolves.toBeUndefined()
  })

  it("floors the boundary: item total 98.996 is under $99, so $3.99 is refused", async () => {
    const h = harness({})
    const c = { ...cart(3.99), item_total: 98.996, item_subtotal: 98.996, total: 102.986 }
    await expect(assertDealsAndFeesRules(h.container, c)).rejects.toThrow("Shipping changed")
  })

  it("only logs once money has moved", async () => {
    const warn = jest.fn()
    const services: Record<string, unknown> = {
      [ContainerRegistrationKeys.LOGGER]: { warn },
      [ContainerRegistrationKeys.QUERY]: { graph: async () => ({ data: [{ id: "so_1", prices: PRICES }] }) },
      deals: { getSettings: async () => DEFAULT_DEALS_FEES_SETTINGS, listDeals: async () => [] },
    }
    const container = { resolve: (k: string) => services[k] } as never
    const paid = { ...cart(0), payment_collection: { payment_sessions: [{ provider_id: "pp_cashapp_default", status: "authorized", amount: 148 }] } }
    await expect(assertDealsAndFeesRules(container, paid as never)).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Shipping changed"))
  })
})

describe("the settle path never starts a workflow or takes the cart lock", () => {
  // Real settleShippingTier with its default re-derive, over in-memory module doubles. Medusa's computeActions emits a REMOVE
  // and an ADD for every existing adjustment, line items included: only the shipping ones may be written.
  const build = (opts: { itemTotal: number; amount: number; shipAdj: number; fireDiscount?: number }) => {
    const lock = { execute: jest.fn(), acquire: jest.fn(), release: jest.fn() }
    const cartModule = {
      updateShippingMethods: jest.fn(async () => []),
      addShippingMethodAdjustments: jest.fn(async () => []),
      deleteShippingMethodAdjustments: jest.fn(async () => undefined),
      upsertLineItemAdjustments: jest.fn(async () => []),
      deleteLineItemAdjustments: jest.fn(async () => undefined),
    }
    const cart = {
      id: "cart_1", currency_code: "usd", item_total: opts.itemTotal, email: "buyer@example.com",
      promotions: [{ code: "FIRE20" }],
      items: [{ id: "li_1", adjustments: [{ id: "adj_1", item_id: "li_1", code: "FIRE20", amount: opts.fireDiscount ?? 100 }] }],
      shipping_methods: [{ id: "sm_1", amount: opts.amount, shipping_option_id: "so_1", adjustments: [{ id: "sa_1", code: "FIRE20", amount: opts.shipAdj }] }],
    }
    const computeActions = jest.fn(async () => [
      { action: "removeItemAdjustment", adjustment_id: "adj_1", code: "FIRE20" },
      { action: "addItemAdjustment", item_id: "li_1", amount: 150, code: "FIRE20" },
      { action: "removeShippingMethodAdjustment", adjustment_id: "sa_1", code: "FIRE20" },
      { action: "addShippingMethodAdjustment", shipping_method_id: "sm_1", amount: 3.99, code: "FIRE20" },
    ])
    const settings = { ...DEFAULT_DEALS_FEES_SETTINGS, promotion_caps_enabled: true, promotion_caps: [{ code: "FIRE20", max_discount_cents: 10000 }] }
    const services: Record<string, unknown> = {
      [ContainerRegistrationKeys.QUERY]: {
        graph: async ({ entity }: { entity: string }) =>
          entity === "cart" ? { data: [cart] } : entity === "promotion" ? { data: [{ id: "promo_1", code: "FIRE20" }] } : { data: [{ id: "so_1", prices: PRICES }] },
      },
      [Modules.CART]: cartModule,
      [Modules.PROMOTION]: { computeActions },
      [Modules.LOCKING]: lock,
      deals: { getSettings: async () => settings, listDeals: async () => [] },
    }
    return { container: { resolve: (k: string) => services[k] } as never, cartModule, lock, computeActions }
  }

  it("a tier flip re-derives only shipping adjustments, without the lock or a workflow", async () => {
    const h = build({ itemTotal: 150, amount: 3.99, shipAdj: 3.99 })
    await settleShippingTier(h.container, "cart_1")
    expect(h.cartModule.updateShippingMethods).toHaveBeenCalledWith([{ id: "sm_1", amount: 0 }])
    expect(h.computeActions).toHaveBeenCalledTimes(1)
    expect(h.cartModule.deleteShippingMethodAdjustments).toHaveBeenCalledWith(["sa_1"])
    expect(h.cartModule.addShippingMethodAdjustments).toHaveBeenCalledWith([
      { code: "FIRE20", amount: 3.99, shipping_method_id: "sm_1", promotion_id: "promo_1" },
    ])
    expect(h.cartModule.upsertLineItemAdjustments).not.toHaveBeenCalled()
    expect(h.cartModule.deleteLineItemAdjustments).not.toHaveBeenCalled()
    expect(h.lock.execute).not.toHaveBeenCalled()
    expect(h.lock.acquire).not.toHaveBeenCalled()
  })

  it("never imports or runs a workflow", async () => {
    const fs = await import("fs")
    const path = await import("path")
    const src = fs.readFileSync(path.join(__dirname, "..", "shipping-tier.ts"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")
    expect(src).not.toMatch(/core-flows/)
    expect(src).not.toMatch(/\.run\(/)
    expect(src).not.toMatch(/Workflow\(/)
  })

  it("FIRE20 over the $100 cap plus a tier flip: the whole settle ends with the discount at the cap", async () => {
    // Medusa left $150 (uncapped, 25% of $600 say) on the line; the caps step scales it to $100; the tier step must not undo it.
    const h = build({ itemTotal: 150, amount: 3.99, shipAdj: 3.99, fireDiscount: 150 })
    const caps = CART_SETTLE_STEPS.find((x) => x.name === "promotion-caps")!
    const tier = CART_SETTLE_STEPS.find((x) => x.name === "shipping-tier")!
    await caps.run(h.container, "cart_1")
    expect(h.cartModule.upsertLineItemAdjustments).toHaveBeenCalledTimes(1)
    const written = (h.cartModule.upsertLineItemAdjustments.mock.calls[0] as unknown as [Array<{ amount: number }>])[0]
    expect(written.reduce((a, r) => a + r.amount, 0)).toBe(100)
    await tier.run(h.container, "cart_1")
    expect(h.cartModule.upsertLineItemAdjustments).toHaveBeenCalledTimes(1) // untouched by the tier step
    expect(h.cartModule.deleteLineItemAdjustments).not.toHaveBeenCalled()
    expect(h.cartModule.addShippingMethodAdjustments).toHaveBeenCalledTimes(1)
  })
})

describe("loadTierPrices read failure", () => {
  const failing = (warn = jest.fn()) => {
    const services: Record<string, unknown> = {
      [ContainerRegistrationKeys.LOGGER]: { warn },
      [ContainerRegistrationKeys.QUERY]: { graph: async () => { throw new Error("db down") } },
      deals: { getSettings: async () => DEFAULT_DEALS_FEES_SETTINGS, listDeals: async () => [] },
    }
    return { container: { resolve: (k: string) => services[k] } as never, warn }
  }
  const cart = (sessions: unknown[]) => ({
    id: "cart_1", total: 151.99, currency_code: "usd", item_total: 148, item_subtotal: 148, shipping_total: 3.99,
    credit_lines: [], items: [],
    shipping_methods: [{ id: "sm_1", amount: 3.99, shipping_option_id: "so_1", adjustments: [] }],
    payment_collection: { payment_sessions: sessions },
  })

  it("reports ok false", async () => {
    await expect(loadTierPrices(failing().container, ["so_1"])).resolves.toEqual({ prices: new Map(), ok: false })
  })

  it("refuses with the stale-tier message before money moves", async () => {
    await expect(assertDealsAndFeesRules(failing().container, cart([]) as never)).rejects.toThrow("Shipping changed")
  })

  it("only logs once money has moved", async () => {
    const f = failing()
    const paid = [{ provider_id: "pp_cashapp_default", status: "authorized", amount: 151.99 }]
    await expect(assertDealsAndFeesRules(f.container, cart(paid) as never)).resolves.toBeUndefined()
    expect(f.warn).toHaveBeenCalledWith(expect.stringContaining("Shipping changed"))
  })

  it("the settle step stays fail-open: a failed read changes nothing and does not throw", async () => {
    const f = failing()
    const base = { id: "cart_1", currency_code: "usd", item_total: 148, shipping_methods: [{ id: "sm_1", amount: 0, shipping_option_id: "so_1" }] }
    const updateShippingMethods = jest.fn()
    const services: Record<string, unknown> = {
      [ContainerRegistrationKeys.QUERY]: { graph: async ({ entity }: { entity: string }) => { if (entity === "cart") return { data: [base] }; throw new Error("down") } },
      [Modules.CART]: { updateShippingMethods },
    }
    await expect(settleShippingTier({ resolve: (k: string) => services[k] } as never, "cart_1")).resolves.toBe(0)
    expect(updateShippingMethods).not.toHaveBeenCalled()
    expect(f.warn).not.toHaveBeenCalled()
  })
})

describe("settleShippingTier skips the reprice once money has moved", () => {
  const run = async (payment_collection: unknown) => {
    const rederive = jest.fn(async () => undefined)
    const updateShippingMethods = jest.fn(async () => [])
    const cart = {
      id: "cart_1", currency_code: "usd", item_total: 148, payment_collection,
      shipping_methods: [{ id: "sm_1", amount: 0, shipping_option_id: "so_1", adjustments: [{ amount: 9 }] }],
    }
    const services: Record<string, unknown> = {
      [ContainerRegistrationKeys.QUERY]: { graph: async ({ entity }: { entity: string }) => (entity === "cart" ? { data: [cart] } : { data: [{ id: "so_1", prices: PRICES }] }) },
      [Modules.CART]: { updateShippingMethods },
    }
    const n = await settleShippingTier({ resolve: (k: string) => services[k] } as never, "cart_1", rederive)
    return { n, rederive, updateShippingMethods }
  }

  it.each([
    ["an authorized session", { payment_sessions: [{ provider_id: "pp_cashapp_default", status: "authorized" }] }],
    ["a captured session", { payment_sessions: [{ provider_id: "pp_system_default", status: "captured" }] }],
    ["a held crypto transaction", { payment_sessions: [{ provider_id: "pp_crypto_default", status: "pending", data: { verification: { ok: true } } }] }],
    ["a native payment record", { payment_sessions: [], payments: [{ id: "pay_1", captured_at: new Date() }] }],
  ])("%s: no reprice, no adjustments", async (_n, pc) => {
    const r = await run(pc)
    expect(r.n).toBe(0)
    expect(r.updateShippingMethods).not.toHaveBeenCalled()
    expect(r.rederive).not.toHaveBeenCalled()
  })

  it("a pending session with nothing paid is still repriced", async () => {
    const r = await run({ payment_sessions: [{ provider_id: "pp_cashapp_default", status: "pending" }] })
    expect(r.n).toBe(1)
    expect(r.updateShippingMethods).toHaveBeenCalledWith([{ id: "sm_1", amount: 3.99 }])
  })
})

describe("settleShippingTier uses the guard's definition of money moved", () => {
  const run = async (payment_collection: unknown) => {
    const rederive = jest.fn(async () => undefined)
    const updateShippingMethods = jest.fn(async () => [])
    const cart = {
      id: "cart_1", currency_code: "usd", item_total: 148, payment_collection,
      shipping_methods: [{ id: "sm_1", amount: 0, shipping_option_id: "so_1", adjustments: [] }],
    }
    const services: Record<string, unknown> = {
      [ContainerRegistrationKeys.QUERY]: { graph: async ({ entity }: { entity: string }) => (entity === "cart" ? { data: [cart] } : { data: [{ id: "so_1", prices: PRICES }] }) },
      [Modules.CART]: { updateShippingMethods },
    }
    const n = await settleShippingTier({ resolve: (k: string) => services[k] } as never, "cart_1", rederive)
    return { n, updateShippingMethods }
  }

  it.each(["error", "canceled", "expired"])("a %s crypto session with a stale hash does not freeze the cart", async (status) => {
    const r = await run({ payment_sessions: [{ provider_id: "pp_crypto_default", status, data: { tx: "0xabc", verification: { ok: true }, pending_tx: "0xabc" } }] })
    expect(r.n).toBe(1)
    expect(r.updateShippingMethods).toHaveBeenCalledWith([{ id: "sm_1", amount: 3.99 }])
  })

  it("a processable session holding a hash still freezes the cart", async () => {
    const r = await run({ payment_sessions: [{ provider_id: "pp_crypto_default", status: "pending", data: { verification: { ok: true } } }] })
    expect(r.n).toBe(0)
  })
})

describe("rederiveShippingAdjustments finds codes the adjustments do not show", () => {
  const build = (cart: Record<string, unknown>) => {
    const cartModule = {
      updateShippingMethods: jest.fn(async () => []),
      addShippingMethodAdjustments: jest.fn(async () => []),
      deleteShippingMethodAdjustments: jest.fn(async () => undefined),
    }
    const computeActions = jest.fn(async () => [{ action: "addShippingMethodAdjustment", shipping_method_id: "sm_1", amount: 12.99, code: "SHIPFREE" }])
    const services: Record<string, unknown> = {
      [ContainerRegistrationKeys.QUERY]: {
        graph: async ({ entity }: { entity: string }) =>
          entity === "cart" ? { data: [cart] } : entity === "promotion" ? { data: [{ id: "promo_1", code: "SHIPFREE" }] } : { data: [{ id: "so_1", prices: PRICES }] },
      },
      [Modules.CART]: cartModule,
      [Modules.PROMOTION]: { computeActions },
      deals: { getSettings: async () => DEFAULT_DEALS_FEES_SETTINGS, listDeals: async () => [] },
    }
    return { container: { resolve: (k: string) => services[k] } as never, cartModule, computeActions }
  }
  // $150 cart with a 100%-off shipping code: shipping $0, so no shipping adjustment exists. Remove an item to $85: Medusa left shipping stale at $0.
  const stale = { id: "cart_1", currency_code: "usd", item_total: 85, items: [], shipping_methods: [{ id: "sm_1", amount: 0, shipping_option_id: "so_1", adjustments: [] }] }

  it("a shipping code in cart.promotions with no adjustment: reprice to $12.99 and the code is applied", async () => {
    const h = build({ ...stale, promotions: [{ code: "SHIPFREE" }] })
    await settleShippingTier(h.container, "cart_1")
    expect(h.cartModule.updateShippingMethods).toHaveBeenCalledWith([{ id: "sm_1", amount: 12.99 }])
    expect(h.computeActions).toHaveBeenCalledWith(["SHIPFREE"], expect.anything())
    expect(h.cartModule.addShippingMethodAdjustments).toHaveBeenCalledWith([{ code: "SHIPFREE", amount: 12.99, shipping_method_id: "sm_1", promotion_id: "promo_1" }])
  })

  it("an automatic promotion with no code and no adjustment is still evaluated", async () => {
    const h = build({ ...stale, promotions: [] })
    await settleShippingTier(h.container, "cart_1")
    expect(h.computeActions).toHaveBeenCalledWith([], expect.anything())
    expect(h.cartModule.addShippingMethodAdjustments).toHaveBeenCalledTimes(1)
  })
})

describe("operators other than gte and lt are left alone", () => {
  const LTE: TierPrice[] = [
    { currency_code: "usd", amount: 12.99, price_rules: [rule("lte", 99)] },
    { currency_code: "usd", amount: 3.99, price_rules: [rule("gt", 99)] },
  ]

  it("expectedShippingCents cannot judge a tier using lte, gt or eq", () => {
    expect(expectedShippingCents(LTE, "usd", 9900)).toBeNull()
    expect(expectedShippingCents([{ currency_code: "usd", amount: 1, price_rules: [rule("eq", 99)] }], "usd", 9900)).toBeNull()
    expect(expectedShippingCents(PRICES, "usd", 9900)).toBe(399)
  })

  it("an lte 99 tier at 99.004 is left untouched by settle", async () => {
    const h = harness({ id: "cart_1", currency_code: "usd", item_total: 99.004, promotions: [], shipping_methods: [{ id: "sm_1", amount: 3.99, shipping_option_id: "so_1" }] }, LTE)
    await expect(settleShippingTier(h.container, "cart_1", h.rederive)).resolves.toBe(0)
    expect(h.updateShippingMethods).not.toHaveBeenCalled()
    expect(h.rederive).not.toHaveBeenCalled()
  })

  it("an lte 99 tier at 99.004 is not refused by the guard", async () => {
    const h = harness({}, LTE)
    const c = {
      id: "cart_1", total: 103.0, currency_code: "usd", item_total: 99.004, item_subtotal: 99.004, shipping_total: 3.99, credit_lines: [], items: [],
      shipping_methods: [{ id: "sm_1", amount: 3.99, shipping_option_id: "so_1", adjustments: [] }],
      payment_collection: { payment_sessions: [] as never[] },
    }
    await expect(assertDealsAndFeesRules(h.container, c)).resolves.toBeUndefined()
  })
})
