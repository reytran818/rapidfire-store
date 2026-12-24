import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { DEAL_SEEDS } from "../../deals/config"
import { signBundleLine } from "../../deals/sign"
import { assertDealsAndFeesRules, CartForPricingGuard } from "../guard"
import { DEFAULT_DEALS_FEES_SETTINGS, DealsFeesSettings } from "../settings"

import { repriceBundles } from "../../deals/reprice"

// The real repricer reads the catalog; the guard only needs its answer.
jest.mock("../../deals/reprice", () => ({ repriceBundles: jest.fn(async () => new Map()) }))
const repriceMock = repriceBundles as jest.Mock

process.env.AGE_VERIFICATION_SECRET = "guard-test-secret-guard-test"

const savedCryptoSwitch = process.env.CRYPTO_PAYMENTS_ENABLED
beforeEach(() => { process.env.CRYPTO_PAYMENTS_ENABLED = "true" })
afterAll(() => {
  if (savedCryptoSwitch === undefined) delete process.env.CRYPTO_PAYMENTS_ENABLED
  else process.env.CRYPTO_PAYMENTS_ENABLED = savedCryptoSwitch
})

const ON: DealsFeesSettings = {
  ...DEFAULT_DEALS_FEES_SETTINGS,
  first_order_free_shipping_enabled: true,
  crypto_discount_enabled: true,
  cashapp_fee_enabled: true,
}

function container(settings: DealsFeesSettings, priorOrders: Array<Record<string, unknown>> = []) {
  const services: Record<string, unknown> = {
    deals: {
      getSettings: async () => settings,
      listDeals: async () => DEAL_SEEDS.map((d) => ({ ...d, status: "active" })),
    },
    [ContainerRegistrationKeys.PG_CONNECTION]: { raw: async () => ({ rows: priorOrders }) },
  }
  return { resolve: (key: string) => services[key] } as never
}

const cart = (over: Partial<CartForPricingGuard> = {}): CartForPricingGuard => ({
  id: "cart_1",
  email: "buyer@example.com",
  total: 105.65,
  item_total: 100,
  item_subtotal: 100,
  shipping_total: 12.99,
  credit_lines: [],
  items: [],
  shipping_methods: [],
  payment_collection: { payment_sessions: [] },
  ...over,
})

const session = (provider_id: string, amount: number, status = "pending") => ({ provider_id, amount, status })
const fee = { reference: "payment_method_fee", reference_id: "pp_cashapp_default", amount: -5.65 }
const discount = { reference: "payment_method_discount", reference_id: "pp_crypto_default", amount: 5 }

describe("assertDealsAndFeesRules: payment-method pricing", () => {
  it("passes a Cash App cart with the right fee line and a session for the displayed total", async () => {
    const c = cart({ total: 118.64, credit_lines: [fee], payment_collection: { payment_sessions: [session("pp_cashapp_default", 118.64)] } })
    await expect(assertDealsAndFeesRules(container(ON), c)).resolves.toBeUndefined()
  })

  it("passes a crypto cart with the discount line", async () => {
    const c = cart({ total: 107.99, credit_lines: [discount], payment_collection: { payment_sessions: [session("pp_crypto_default", 107.99)] } })
    await expect(assertDealsAndFeesRules(container(ON), c)).resolves.toBeUndefined()
  })

  it("refuses a Cash App session without the fee line, and the crypto discount on a Cash App session", async () => {
    await expect(
      assertDealsAndFeesRules(container(ON), cart({ total: 112.99, payment_collection: { payment_sessions: [session("pp_cashapp_default", 112.99)] } }))
    ).rejects.toThrow("payment method")
    await expect(
      assertDealsAndFeesRules(container(ON), cart({ total: 107.99, credit_lines: [discount], payment_collection: { payment_sessions: [session("pp_cashapp_default", 107.99)] } }))
    ).rejects.toThrow("payment method")
  })

  it("refuses a session whose amount is not the cart total to the cent (the displayed total is the charged total)", async () => {
    const c = cart({ total: 118.64, credit_lines: [fee], payment_collection: { payment_sessions: [session("pp_cashapp_default", 118.63)] } })
    await expect(assertDealsAndFeesRules(container(ON), c)).rejects.toThrow("payment method")
  })

  it("ignores sessions that are not payable (canceled) and credit lines of other kinds", async () => {
    const c = cart({
      total: 112.99,
      credit_lines: [{ reference: "store-credit", reference_id: "hold", amount: 0 }],
      payment_collection: { payment_sessions: [session("pp_cashapp_default", 1, "canceled"), session("pp_octopay_native", 112.99)] },
    })
    await expect(assertDealsAndFeesRules(container(ON), c)).resolves.toBeUndefined()
  })

  it("a crypto payment already on its way keeps the rate it was quoted at when the owner changes the rate", async () => {
    const quoted = { reference: "payment_method_discount", reference_id: "pp_crypto_default", amount: 5, metadata: { percent: 5 } }
    const onItsWay = (rate: number) =>
      assertDealsAndFeesRules(
        container({ ...ON, crypto_discount_percent: rate }),
        cart({
          total: 107.99,
          credit_lines: [quoted],
          payment_collection: { payment_sessions: [{ ...session("pp_crypto_default", 107.99, "pending"), data: { pending_tx: "0xabc", chain: "polygon" } }] },
        })
      )
    await expect(onItsWay(5)).resolves.toBeUndefined()
    await expect(onItsWay(3)).resolves.toBeUndefined() // owner lowered it after the shopper paid
    // without a transaction the same cart is NOT protected: the shopper must choose again at the new rate
    await expect(
      assertDealsAndFeesRules(container({ ...ON, crypto_discount_percent: 3 }), cart({ total: 107.99, credit_lines: [quoted], payment_collection: { payment_sessions: [session("pp_crypto_default", 107.99)] } }))
    ).rejects.toThrow("payment method")
    // a forged amount on a locked cart is still refused (the recorded percent must produce the amount)
    await expect(
      assertDealsAndFeesRules(
        container(ON),
        cart({
          total: 100,
          credit_lines: [{ ...quoted, amount: 12, metadata: { percent: 5 } }],
          payment_collection: { payment_sessions: [{ ...session("pp_crypto_default", 100, "pending"), data: { pending_tx: "0xabc" } }] },
        })
      )
    ).rejects.toThrow("payment method")
  })

  it("rules OFF (the default): plain carts pass and a leftover line is refused", async () => {
    await expect(
      assertDealsAndFeesRules(container(DEFAULT_DEALS_FEES_SETTINGS), cart({ total: 112.99, payment_collection: { payment_sessions: [session("pp_cashapp_default", 112.99)] } }))
    ).resolves.toBeUndefined()
    await expect(
      assertDealsAndFeesRules(container(DEFAULT_DEALS_FEES_SETTINGS), cart({ total: 107.34, credit_lines: [fee], payment_collection: { payment_sessions: [session("pp_cashapp_default", 107.34)] } }))
    ).rejects.toThrow("payment method")
  })
})

describe("assertDealsAndFeesRules: first-order shipping", () => {
  const withPromo = (over: Partial<CartForPricingGuard> = {}) =>
    cart({
      shipping_total: 0,
      total: 100,
      shipping_methods: [{ adjustments: [{ code: "FIRST-ORDER-FREE-SHIPPING", amount: 12.99 }] }],
      ...over,
    })

  it("passes a first order over the threshold", async () => {
    await expect(assertDealsAndFeesRules(container(ON, []), withPromo())).resolves.toBeUndefined()
  })
  it("refuses when the buyer has ordered before, the subtotal is under the threshold, or the rule is off", async () => {
    const prior = [{ id: "o1", status: "completed", customer_id: null, email: "buyer@example.com" }]
    await expect(assertDealsAndFeesRules(container(ON, prior), withPromo())).rejects.toThrow("first-order")
    await expect(assertDealsAndFeesRules(container(ON, []), withPromo({ item_subtotal: 48.99 }))).rejects.toThrow("first-order")
    await expect(assertDealsAndFeesRules(container(DEFAULT_DEALS_FEES_SETTINGS, []), withPromo())).rejects.toThrow("first-order")
  })
  it("a cancelled earlier order does not block it", async () => {
    const prior = [{ id: "o1", status: "canceled", customer_id: null, email: "buyer@example.com" }]
    await expect(assertDealsAndFeesRules(container(ON, prior), withPromo())).resolves.toBeUndefined()
  })
})

describe("assertDealsAndFeesRules: promotion cap", () => {
  const adj = (amount: number, i = 1) => ({ id: `a${i}`, code: "FIRE20", amount })
  it("refuses a capped code above its cap and passes one at or under it", async () => {
    const over = cart({ items: [{ id: "i1", adjustments: [adj(80), adj(30, 2)] }] })
    await expect(assertDealsAndFeesRules(container(ON), over)).rejects.toThrow("maximum")
    const ok = cart({ items: [{ id: "i1", adjustments: [adj(70), adj(30, 2)] }] })
    await expect(assertDealsAndFeesRules(container(ON), ok)).resolves.toBeUndefined()
  })
  it("caps switched off: no check", async () => {
    const over = cart({ items: [{ id: "i1", adjustments: [adj(500)] }] })
    await expect(assertDealsAndFeesRules(container({ ...ON, promotion_caps_enabled: false }), over)).resolves.toBeUndefined()
  })
})

describe("assertDealsAndFeesRules: deal bundles", () => {
  const line = (variant: string, over: Record<string, unknown> = {}) => {
    const claim = {
      cart_id: "cart_1", instance_id: "bdl_1", deal_id: "extracts-3g", variation_index: 0, variant_id: variant,
      quantity: 1, unit_cents: 2000, bundle_units: 3, bundle_total_cents: 6000, deal_version: "0",
    }
    return {
      id: `li_${variant}`, variant_id: variant, quantity: 1, unit_price: 20, is_custom_price: true,
      metadata: { bundle: { instance_id: "bdl_1", deal_id: "extracts-3g", variation_index: 0, bundle_units: 3, bundle_total_cents: 6000, deal_version: "0", sig: signBundleLine(claim) } },
      ...over,
    }
  }
  it("passes a whole signed bundle and refuses a partial one or a forged custom price", async () => {
    await expect(assertDealsAndFeesRules(container(ON), cart({ items: [line("v1"), line("v2"), line("v3")] }))).resolves.toBeUndefined()
    await expect(assertDealsAndFeesRules(container(ON), cart({ items: [line("v1"), line("v2")] }))).rejects.toThrow("bundle")
    await expect(
      assertDealsAndFeesRules(container(ON), cart({ items: [{ id: "x", variant_id: "v9", quantity: 1, unit_price: 0.5, is_custom_price: true, metadata: {} }] }))
    ).rejects.toThrow("bundle")
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// Money that has moved is never refused by a business rule (liveness); integrity is always checked.
// ---------------------------------------------------------------------------------------------------------------------
describe("assertDealsAndFeesRules: money already moved", () => {
  function world(settings: DealsFeesSettings, opts: { prior?: Array<Record<string, unknown>>; dealStatus?: "active" | "draft"; dealUpdatedAt?: number } = {}) {
    const logs: string[] = []
    const services: Record<string, unknown> = {
      deals: {
        getSettings: async () => settings,
        listDeals: async () =>
          DEAL_SEEDS.map((d) => ({ ...d, status: opts.dealStatus ?? "active", updated_at: opts.dealUpdatedAt ? new Date(opts.dealUpdatedAt) : undefined })),
      },
      [ContainerRegistrationKeys.PG_CONNECTION]: { raw: async () => ({ rows: opts.prior ?? [] }) },
      [ContainerRegistrationKeys.LOGGER]: { warn: (m: string) => logs.push(m) },
    }
    return { logs, container: { resolve: (key: string) => services[key] } as never }
  }

  const bundleLine = (variant: string, version = "0") => {
    const claim = {
      cart_id: "cart_1", instance_id: "bdl_1", deal_id: "extracts-3g", variation_index: 0, variant_id: variant,
      quantity: 1, unit_cents: 2000, bundle_units: 3, bundle_total_cents: 6000, deal_version: version,
    }
    return {
      id: `li_${variant}`, variant_id: variant, quantity: 1, unit_price: 20, is_custom_price: true,
      metadata: { bundle: { instance_id: "bdl_1", deal_id: "extracts-3g", variation_index: 0, bundle_units: 3, bundle_total_cents: 6000, deal_version: version, sig: signBundleLine(claim) } },
    }
  }
  const bundle = () => [bundleLine("v1"), bundleLine("v2"), bundleLine("v3")]
  const recorded = { reference: "payment_method_discount", reference_id: "pp_crypto_default", amount: 3, metadata: { percent: 5 } }
  const onItsWay = (amount = 57) => ({ payment_collection: { payment_sessions: [{ provider_id: "pp_crypto_default", status: "pending", amount, data: { pending_tx: "0xabc", chain: "polygon" } }] } })
  const notYet = (amount = 57) => ({ payment_collection: { payment_sessions: [{ provider_id: "pp_crypto_default", status: "pending", amount }] } })
  const promo = [{ adjustments: [{ code: "FIRST-ORDER-FREE-SHIPPING", amount: 12.99 }] }]
  const base = (over: Partial<CartForPricingGuard> = {}) =>
    cart({ total: 57, item_total: 60, item_subtotal: 60, shipping_total: 0, credit_lines: [recorded], items: bundle(), shipping_methods: promo, ...onItsWay(), ...over })

  it("(a) a deal set to draft, or edited, AFTER the coins were sent does not refuse the paid order; staff are told", async () => {
    for (const opts of [{ dealStatus: "draft" as const }, { dealUpdatedAt: 99_000 }]) {
      const w = world(ON, opts)
      await expect(assertDealsAndFeesRules(w.container, base())).resolves.toBeUndefined()
      expect(w.logs.join(" ")).toContain("rule changed after money moved on cart cart_1")
    }
    // the same cart before any transaction is refused
    await expect(assertDealsAndFeesRules(world(ON, { dealStatus: "draft" }).container, base(notYet()))).rejects.toThrow("no longer available")
    await expect(assertDealsAndFeesRules(world(ON, { dealUpdatedAt: 99_000 }).container, base(notYet()))).rejects.toThrow("changed after you added")
  })

  it("keeps a card's signed bundle after authorization when the deal becomes draft, only at completion", async () => {
    const c = base({ total: 60, credit_lines: [], payment_collection: { payment_sessions: [session("pp_octopay_native", 60)] } })
    await expect(assertDealsAndFeesRules(world(ON).container, c)).resolves.toBeUndefined()
    // The gateway authorizes, but the plugin's native session remains pending until completion.
    const changed = world(ON, { dealStatus: "draft" })
    await expect(assertDealsAndFeesRules(changed.container, c, { phase: "completion" })).resolves.toBeUndefined()
    expect(changed.logs.join(" ")).toContain("rule changed after money moved")
    await expect(assertDealsAndFeesRules(changed.container, c)).rejects.toThrow("no longer available")
    const tampered = { ...c, items: bundle().slice(0, 2) }
    await expect(assertDealsAndFeesRules(changed.container, tampered, { phase: "completion" })).rejects.toThrow("bundle")
    await expect(assertDealsAndFeesRules(changed.container, { ...c, payment_collection: { payment_sessions: [session("pp_octopay_native", 59)] } }, { phase: "completion" }))
      .rejects.toThrow("payment method")
  })

  it("protects all card liveness rules at completion, but not a leftover card behind another provider", async () => {
    const settings = { ...ON, first_order_free_shipping_enabled: false, promotion_caps_enabled: true, promotion_caps: [{ code: "FIRE20", max_discount_cents: 100 }] }
    const changed = world(settings)
    const c = base({ total: 60, credit_lines: [], items: bundle().map((i) => ({ ...i, adjustments: [{ code: "FIRE20", amount: 10 }] })), payment_collection: { payment_sessions: [session("pp_octopay_native", 60)] } })
    await expect(assertDealsAndFeesRules(changed.container, c, { phase: "completion" })).resolves.toBeUndefined()
    expect(changed.logs.join(" ")).toContain("2 rule(s)")
    await expect(assertDealsAndFeesRules(changed.container, c)).rejects.toThrow("first-order")
    c.payment_collection!.payment_sessions!.unshift(session("pp_crypto_default", 60))
    await expect(assertDealsAndFeesRules(changed.container, c, { phase: "completion" })).rejects.toThrow()
  })

  it("(b) first-order shipping: rule switched off, threshold raised, or a second order completed first, after the coins were sent", async () => {
    const prior = [{ id: "o1", status: "completed", customer_id: null, email: "buyer@example.com" }]
    for (const w of [
      world({ ...ON, first_order_free_shipping_enabled: false }),
      world({ ...ON, first_order_min_subtotal_cents: 100_000 }),
      world(ON, { prior }),
    ]) {
      await expect(assertDealsAndFeesRules(w.container, base())).resolves.toBeUndefined()
      expect(w.logs.join(" ")).toContain("first-order")
    }
    await expect(assertDealsAndFeesRules(world(ON, { prior }).container, base(notYet()))).rejects.toThrow("first-order")
  })

  it("(c) a promotion cap changed (or a code now over its cap) after the coins were sent", async () => {
    const over = { items: [...bundle().map((l, i) => (i === 0 ? { ...l, adjustments: [{ id: "a1", code: "FIRE20", amount: 150 }] } : l))] }
    const w = world({ ...ON, promotion_caps: [{ code: "FIRE20", max_discount_cents: 10_000 }] })
    await expect(assertDealsAndFeesRules(w.container, base(over))).resolves.toBeUndefined()
    expect(w.logs.join(" ")).toContain("maximum")
    await expect(assertDealsAndFeesRules(world(ON).container, base({ ...over, ...notYet() }))).rejects.toThrow("maximum")
  })

  it("the payment-method rate changed after the coins were sent: the recorded rate is honoured", async () => {
    const w = world({ ...ON, crypto_discount_percent: 3 })
    await expect(assertDealsAndFeesRules(w.container, base())).resolves.toBeUndefined()
  })

  it("OctoSwitch: a captured card is never refused for a rule that changed, an unpaid one is", async () => {
    const card = (status: string) => ({
      credit_lines: [],
      total: 60,
      payment_collection: { payment_sessions: [{ provider_id: "pp_octopay_native", status, amount: 60 }] },
    })
    const prior = [{ id: "o1", status: "completed", customer_id: null, email: "buyer@example.com" }]
    for (const status of ["captured", "authorized"]) {
      const w = world({ ...ON, first_order_free_shipping_enabled: false }, { dealStatus: "draft", prior })
      await expect(assertDealsAndFeesRules(w.container, base(card(status)))).resolves.toBeUndefined()
      expect(w.logs.length).toBe(1)
    }
    await expect(assertDealsAndFeesRules(world(ON, { dealStatus: "draft" }).container, base(card("pending")))).rejects.toThrow()
  })

  it("integrity still applies once money moved: wrong session amount, a second payment line, a tampered or incomplete bundle", async () => {
    const w = () => world({ ...ON, first_order_free_shipping_enabled: false }).container
    await expect(assertDealsAndFeesRules(w(), base(onItsWay(56.99)))).rejects.toThrow("payment method")
    await expect(assertDealsAndFeesRules(w(), base({ credit_lines: [recorded, recorded] }))).rejects.toThrow("payment method")
    await expect(assertDealsAndFeesRules(w(), base({ credit_lines: [{ ...recorded, amount: 9 }] }))).rejects.toThrow("payment method")
    const tampered = bundle()
    tampered[0].unit_price = 0.01
    await expect(assertDealsAndFeesRules(w(), base({ items: tampered }))).rejects.toThrow("bundle")
    await expect(assertDealsAndFeesRules(w(), base({ items: bundle().slice(0, 2) }))).rejects.toThrow("bundle")
  })
})

describe("assertDealsAndFeesRules: a bundle's price is refreshed while no money has moved", () => {
  const bundleLine = (variant: string) => {
    const claim = {
      cart_id: "cart_1", instance_id: "bdl_1", deal_id: "extracts-3g", variation_index: 0, variant_id: variant,
      quantity: 1, unit_cents: 2000, bundle_units: 3, bundle_total_cents: 6000, deal_version: "0",
    }
    return {
      id: `li_${variant}`, variant_id: variant, quantity: 1, unit_price: 20, is_custom_price: true,
      metadata: { bundle: { instance_id: "bdl_1", deal_id: "extracts-3g", variation_index: 0, bundle_units: 3, bundle_total_cents: 6000, deal_version: "0", sig: signBundleLine(claim) } },
    }
  }
  const items = () => [bundleLine("v1"), bundleLine("v2"), bundleLine("v3")]
  const withSessions = (sessions: unknown[]) => cart({ total: 60, item_total: 60, item_subtotal: 60, shipping_total: 0, items: items(), payment_collection: { payment_sessions: sessions as never } })
  const unpaid = () => withSessions([])
  const held = () => withSessions([{ provider_id: "pp_crypto_default", status: "pending", amount: 60, data: { pending_tx: "0xabc", chain: "polygon" } }])

  beforeEach(() => repriceMock.mockReset())

  it("a sale that ended after the bundle was added is refused before money, with the existing changed message", async () => {
    repriceMock.mockResolvedValue(new Map([["bdl_1", 6600]]))
    await expect(assertDealsAndFeesRules(container(ON), unpaid())).rejects.toThrow("changed after you added")
    await expect(assertDealsAndFeesRules(container(ON), unpaid(), { phase: "completion" })).rejects.toThrow("changed after you added")
  })

  it("passes when today's price still equals the signed one", async () => {
    repriceMock.mockResolvedValue(new Map([["bdl_1", 6000]]))
    await expect(assertDealsAndFeesRules(container(ON), unpaid())).resolves.toBeUndefined()
  })

  it("once money is held the order completes and the catalog is not even read", async () => {
    repriceMock.mockResolvedValue(new Map([["bdl_1", 6600]]))
    await expect(assertDealsAndFeesRules(container(ON), held())).resolves.toBeUndefined()
    expect(repriceMock).not.toHaveBeenCalled()
  })
})


it("keeps a submitted crypto cart's recorded discount when crypto is switched off", async () => {
  delete process.env.CRYPTO_PAYMENTS_ENABLED
  const c = cart({ total: 107.99, credit_lines: [{ ...discount, metadata: { percent: 5 } }], payment_collection: { payment_sessions: [{ ...session("pp_crypto_default", 107.99), data: { pending_tx: "submitted" } }] } })
  await expect(assertDealsAndFeesRules(container(ON), c, { phase: "completion" })).resolves.toBeUndefined()
})

it("refuses a leftover unpaid crypto discount while the provider is off", async () => {
  delete process.env.CRYPTO_PAYMENTS_ENABLED
  const c = cart({ total: 107.99, credit_lines: [discount], payment_collection: { payment_sessions: [session("pp_crypto_default", 107.99)] } })
  await expect(assertDealsAndFeesRules(container(ON), c)).rejects.toThrow("payment method")
})
