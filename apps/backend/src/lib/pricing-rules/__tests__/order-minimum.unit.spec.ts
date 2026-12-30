import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { DEAL_SEEDS } from "../../deals/config"
import { assertDealsAndFeesRules, CartForPricingGuard } from "../guard"
import { DEFAULT_DEALS_FEES_SETTINGS } from "../settings"
import { orderMinimumDollars, orderMinimumProblem } from "../order-minimum"
import { clearSnapshot, setSnapshot } from "../../shop-settings/snapshot"

jest.mock("../../deals/reprice", () => ({ repriceBundles: jest.fn(async () => new Map()) }))

const row = (value: number) => ({ key: "orders.minimum_order", value, previous: null, version: 1, changed_at: "2026-12-10T00:00:00.000Z", updated_by: null })

function container() {
  const services: Record<string, unknown> = {
    deals: { getSettings: async () => DEFAULT_DEALS_FEES_SETTINGS, listDeals: async () => DEAL_SEEDS.map((d) => ({ ...d, status: "active" })) },
    [ContainerRegistrationKeys.PG_CONNECTION]: { raw: async () => ({ rows: [] }) },
  }
  return { resolve: (key: string) => services[key] } as never
}
const cart = (subtotal: number, sessions: Array<{ provider_id: string; amount: number; status: string }> = []): CartForPricingGuard => ({
  id: "cart_1", email: "buyer@example.com", total: subtotal, item_total: subtotal, item_subtotal: subtotal, shipping_total: 0,
  credit_lines: [], items: [], shipping_methods: [], payment_collection: { payment_sessions: sessions },
})

beforeEach(() => clearSnapshot())
afterEach(() => clearSnapshot())

describe("the minimum order", () => {
  it("empty table = today: the server variable if it has one, else off", () => {
    expect(orderMinimumDollars({})).toBe(0)
    expect(orderMinimumDollars({ NEXT_PUBLIC_ORDER_MINIMUM: "30" })).toBe(30)
    expect(orderMinimumDollars({ ORDER_MINIMUM: "25.5", NEXT_PUBLIC_ORDER_MINIMUM: "30" })).toBe(25.5)
    expect(orderMinimumDollars({ NEXT_PUBLIC_ORDER_MINIMUM: "-4" })).toBe(0)
    expect(orderMinimumDollars({ NEXT_PUBLIC_ORDER_MINIMUM: "abc" })).toBe(0)
  })

  it("a stored value wins over the real environment, 0 included, and never over an env a caller passes", () => {
    setSnapshot([row(40)])
    expect(orderMinimumDollars()).toBe(40)
    expect(orderMinimumDollars({ NEXT_PUBLIC_ORDER_MINIMUM: "30" })).toBe(30)
    setSnapshot([row(0)])
    process.env.NEXT_PUBLIC_ORDER_MINIMUM = "30"
    try { expect(orderMinimumDollars()).toBe(0) } finally { delete process.env.NEXT_PUBLIC_ORDER_MINIMUM }
  })

  it("the shopper text names the exact number and nothing else", () => {
    expect(orderMinimumProblem(39.99, 40)).toBe("The minimum order is $40.00 before shipping. Please add items to your cart.")
    expect(orderMinimumProblem(40, 40)).toBeNull()
    expect(orderMinimumProblem(1, 0)).toBeNull()
    expect(orderMinimumProblem(undefined, 40)).toBeNull()
  })

  it("the server REFUSES a cart under the minimum before money moves, and the same cart over it passes", async () => {
    setSnapshot([row(40)])
    await expect(assertDealsAndFeesRules(container(), cart(39.99))).rejects.toThrow("The minimum order is $40.00 before shipping")
    await expect(assertDealsAndFeesRules(container(), cart(40))).resolves.toBeUndefined()
  })

  it("never refuses once money has moved (an authorized session): it only logs", async () => {
    setSnapshot([row(40)])
    const paid = cart(20, [{ provider_id: "pp_cashapp_default", amount: 20, status: "authorized" }])
    await expect(assertDealsAndFeesRules(container(), paid, { phase: "completion" })).resolves.toBeUndefined()
  })

  it("with no minimum set nothing changes", async () => {
    await expect(assertDealsAndFeesRules(container(), cart(1))).resolves.toBeUndefined()
  })
})
