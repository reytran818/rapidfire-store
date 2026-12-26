import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { assertCartPricedForPayment, guardCryptoRequote, guardNewPaymentSession, guardOctoSwitchStart } from "../pre-money"
import { DEFAULT_DEALS_FEES_SETTINGS, DealsFeesSettings } from "../settings"

const savedCryptoSwitch = process.env.CRYPTO_PAYMENTS_ENABLED
beforeEach(() => { process.env.CRYPTO_PAYMENTS_ENABLED = "true" })
afterAll(() => {
  if (savedCryptoSwitch === undefined) delete process.env.CRYPTO_PAYMENTS_ENABLED
  else process.env.CRYPTO_PAYMENTS_ENABLED = savedCryptoSwitch
})

const ON: DealsFeesSettings = { ...DEFAULT_DEALS_FEES_SETTINGS, crypto_discount_enabled: true, cashapp_fee_enabled: true }

function container(settings: DealsFeesSettings, cart: Record<string, unknown> | null) {
  const services: Record<string, unknown> = {
    [ContainerRegistrationKeys.QUERY]: { graph: async () => ({ data: cart ? [cart] : [] }) },
    [ContainerRegistrationKeys.PG_CONNECTION]: { raw: async () => ({ rows: [] }) },
    deals: { getSettings: async () => settings, listDeals: async () => [] },
  }
  return { resolve: (key: string) => services[key] }
}

const cart = (over: Record<string, unknown> = {}) => ({
  id: "cart_1",
  completed_at: null,
  total: 104.99,
  item_total: 100,
  item_subtotal: 100,
  shipping_total: 12.99,
  credit_lines: [{ reference: "payment_method_discount", reference_id: "pp_crypto_default", amount: 5, metadata: { percent: 5 } }],
  items: [],
  shipping_methods: [],
  payment_collection: { amount: 107.99, payment_sessions: [] },
  ...over,
})

describe("assertCartPricedForPayment (the guard BEFORE money moves)", () => {
  it("lets a crypto quote be created for a cart priced at today's rate", async () => {
    await expect(assertCartPricedForPayment(container(ON, cart({ total: 107.99 })), "cart_1", "pp_crypto_default")).resolves.toBeUndefined()
  })

  it("refuses a crypto quote at a stale rate, so nothing is paid at the old price", async () => {
    await expect(
      assertCartPricedForPayment(container({ ...ON, crypto_discount_percent: 3 }, cart({ total: 107.99 })), "cart_1", "pp_crypto_default")
    ).rejects.toThrow("payment method")
    await expect(
      assertCartPricedForPayment(container({ ...ON, crypto_discount_enabled: false }, cart({ total: 107.99 })), "cart_1", "pp_crypto_default")
    ).rejects.toThrow("payment method")
  })

  it("refuses a quote when the payment collection is not for the cart total (a refresh was missed)", async () => {
    await expect(
      assertCartPricedForPayment(container(ON, cart({ total: 107.99, payment_collection: { amount: 112.99, payment_sessions: [] } })), "cart_1", "pp_crypto_default")
    ).rejects.toThrow("payment method")
  })

  it("OctoSwitch review / payment session: a leftover crypto or Cash App line is refused, a clean cart passes", async () => {
    await expect(assertCartPricedForPayment(container(ON, cart()), "cart_1", "pp_octopay_native")).rejects.toThrow("payment method")
    await expect(
      assertCartPricedForPayment(container(ON, cart({ credit_lines: [], total: 112.99, payment_collection: null })), "cart_1", "pp_octopay_native")
    ).resolves.toBeUndefined()
  })

  it("a stale deal is refused before payment too", async () => {
    const line = { id: "li", variant_id: "v", quantity: 1, unit_price: 1, is_custom_price: true, metadata: {} }
    await expect(
      assertCartPricedForPayment(container(ON, cart({ credit_lines: [], total: 112.99, items: [line], payment_collection: null })), "cart_1", "pp_octopay_native")
    ).rejects.toThrow("bundle")
  })

  it("does nothing for an unknown or completed cart (the core route answers those)", async () => {
    await expect(assertCartPricedForPayment(container(ON, null), "cart_x", "pp_crypto_default")).resolves.toBeUndefined()
    await expect(assertCartPricedForPayment(container(ON, cart({ completed_at: new Date() })), "cart_1", "pp_crypto_default")).resolves.toBeUndefined()
  })

  describe("shared pool stock, through the real middleware", () => {
    const poolLine = (id: string, quantity: number) => ({
      id,
      quantity,
      product_title: "Blue Dream",
      variant: { manage_inventory: true, inventory_items: [{ inventory_item_id: "pool", required_quantity: 1 }] },
    })
    const poolServices = (available: number, items: unknown[], sessions: unknown[] = []) => {
      const services: Record<string, unknown> = {
        [ContainerRegistrationKeys.QUERY]: {
          graph: async ({ entity }: { entity: string }) => {
            if (entity === "sales_channel") return { data: [{ id: "sc", stock_locations: [{ id: "loc" }] }] }
            if (entity === "inventory_level") return { data: [{ inventory_item_id: "pool", location_id: "loc", stocked_quantity: available, reserved_quantity: 0 }] }
            if (entity === "payment_collection") return { data: [{ id: "paycol_1", cart: { id: "cart_1" } }] }
            if (entity === "payment_session") return { data: [{ id: "payses_1", payment_collection: { cart: { id: "cart_1" } } }] }
            return {
              data: [cart({ credit_lines: [], total: 112.99, payment_collection: sessions.length ? { amount: 112.99, payment_sessions: sessions } : null, items, sales_channel_id: "sc" })],
            }
          },
        },
        [ContainerRegistrationKeys.PG_CONNECTION]: { raw: async () => ({ rows: [] }) },
        deals: { getSettings: async () => DEFAULT_DEALS_FEES_SETTINGS, listDeals: async () => [] },
      }
      return services
    }
    const run = async (middleware: typeof guardNewPaymentSession, services: Record<string, unknown>, body: Record<string, unknown>, params: Record<string, string>) => {
      const next = jest.fn()
      await middleware({ scope: { resolve: (k: string) => services[k] }, body, params } as never, {} as never, next)
      return next.mock.calls[0]?.[0] as { message?: string } | undefined
    }
    const sums = [poolLine("a", 8), poolLine("b", 12)]

    it("each of the four pre-money routes refuses sizes that add up to more than the pool", async () => {
      const services = poolServices(12, sums)
      for (const [middleware, body, params] of [
        [guardNewPaymentSession, { provider_id: "pp_octopay_native" }, { id: "paycol_1" }],
        [guardNewPaymentSession, { provider_id: "pp_crypto_default" }, { id: "paycol_1" }],
        [guardCryptoRequote, {}, { id: "payses_1" }],
        [guardOctoSwitchStart, { cart_id: "cart_1" }, {}],
      ] as const) {
        const error = await run(middleware, services, body as never, params as never)
        expect(error?.message).toMatch(/Blue Dream.*lower a quantity or remove one/)
      }
    })

    it("each of them refuses a cart that was paid at the main store, and lets it through when it never went there", async () => {
      let paid: unknown = { id: "paid" }
      const bridge = { options: { role: "sub-brand" }, findRecord: async () => paid, records: async () => [] }
      const services = { ...poolServices(20, sums), octocartBridge: bridge }
      const routes = [
        [guardNewPaymentSession, { provider_id: "pp_cashapp_default" }, { id: "paycol_1" }],
        [guardCryptoRequote, {}, { id: "payses_1" }],
        [guardOctoSwitchStart, { cart_id: "cart_1" }, {}],
      ] as const
      for (const [middleware, body, params] of routes) expect((await run(middleware, services, body as never, params as never))?.message).toMatch("This cart was ordered already.")
      paid = null
      for (const [middleware, body, params] of routes) expect(await run(middleware, services, body as never, params as never)).toBeUndefined()
    })

    it("refuses a single line over the stock before payment (it used to be found only after the shopper paid)", async () => {
      const error = await run(guardNewPaymentSession, poolServices(12, [poolLine("a", 13)]), { provider_id: "pp_octopay_native" }, { id: "paycol_1" })
      expect(error?.message).toMatch(/Blue Dream.*more than we have/)
    })

    it("lets it through when the pool holds the sum, and when money has already moved", async () => {
      expect(await run(guardNewPaymentSession, poolServices(20, sums), { provider_id: "pp_octopay_native" }, { id: "paycol_1" })).toBeUndefined()
      const paid = poolServices(12, sums, [{ provider_id: "pp_cashapp_default", status: "authorized", amount: 112.99 }])
      expect(await run(guardCryptoRequote, paid, {}, { id: "payses_1" })).toBeUndefined()
    })
  })
})
