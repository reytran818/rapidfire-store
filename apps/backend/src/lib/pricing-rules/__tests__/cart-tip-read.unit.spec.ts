import { clearTipPools, PER_READ, readCartTip, readPool } from "../cart-tip-read"
import { totalAfterAdding } from "../cart-tip"
import { getWholeLineAvailability } from "../../catalog-summary/availability"

jest.mock("../../catalog-summary/availability", () => ({ getWholeLineAvailability: jest.fn() }))

const rule = (operator: string, value: string) => ({ attribute: "item_total", operator, value })
const PRICES = [
  { currency_code: "usd", amount: 12.99, price_rules: [] },
  { currency_code: "usd", amount: 3.99, price_rules: [rule("gte", "99"), rule("lt", "149")] },
  { currency_code: "usd", amount: 0, price_rules: [rule("gte", "149")] },
]
const product = (n: number, over: Record<string, unknown> = {}) => ({
  id: `prod_${n}`, handle: `p-${n}`, title: `P${n}`, thumbnail: null, metadata: {}, sales_channels: [{ id: "sc_1" }],
  categories: [{ id: "cat_a", handle: "accessories" }],
  variants: [{ id: `var_${n}`, title: "1", manage_inventory: true, allow_backorder: false,
    calculated_price: { calculated_amount: 12, currency_code: "usd", is_calculated_price_tax_inclusive: true } }], ...over,
})

function fakeQuery(opts: { products: any[]; group?: boolean; lineInv?: string[]; calls?: any[]; itemTotal?: number; shipping?: number; noMethod?: boolean; total?: number; address?: Record<string, string> | null }) {
  const calls = opts.calls ?? []
  return {
    calls,
    async graph(args: any) {
      calls.push(args)
      switch (args.entity) {
        case "cart": return { data: [{
          id: "cart_1", currency_code: "usd", region_id: "reg_1", sales_channel_id: "sc_1", completed_at: null,
          item_total: opts.itemTotal ?? 90, shipping_total: opts.noMethod ? 0 : opts.shipping ?? 12.99,
          total: opts.total ?? (opts.itemTotal ?? 90) + (opts.noMethod ? 0 : opts.shipping ?? 12.99), promotions: [], credit_lines: [],
          shipping_address: opts.address ?? null,
          customer: opts.group ? { id: "cus_1", groups: [{ id: "g1" }] } : null,
          items: [{ id: "li", variant_id: "var_line", quantity: 1, product_id: "prod_line", is_tax_inclusive: true, adjustments: [] }],
          shipping_methods: opts.noMethod ? [] : [{ id: "sm", shipping_option_id: "so_1", amount: opts.shipping ?? 12.99, adjustments: [] }],
        }] }
        case "promotion": return { data: [] }
        case "shipping_option": return { data: [{ id: "so_1", prices: PRICES }] }
        case "product": {
          if (!args.pagination) return { data: [{ id: "prod_line", categories: [{ id: "cat_a" }] }] }
          const { skip, take } = args.pagination
          const only = args.filters.variants?.id
          const all = only ? opts.products.filter((p) => p.variants.some((v: any) => v.id === only)) : opts.products
          return { data: all.slice(skip, skip + take) }
        }
        case "product_variant": return { data: args.filters.id.map((id: string) => ({
          id, inventory_items: [{ inventory_item_id: id === "var_line" ? (opts.lineInv?.[0] ?? "inv_line") : `inv_${id}` }], price_set: { prices: [{ min_quantity: null, max_quantity: null, price_rules: [], price_list: null }] },
        })) }
        default: return { data: [] }
      }
    },
  }
}
const scope = (query: any) => ({
  resolve: (key: string) => key === "query" ? query : { getCartTip: async () => ({ enabled: true, max_price_cents: 2500, excluded_product_handles: [], excluded_category_handles: [] }) },
}) as any

beforeEach(() => {
  clearTipPools()
  ;(getWholeLineAvailability as jest.Mock).mockImplementation(async (_q: unknown, i: { variant_ids: string[] }) => Object.fromEntries(i.variant_ids.map((v) => [v, { availability: 5 }])))
})

describe("readPool", () => {
  it("pages through every allow-listed product instead of stopping at the first window", async () => {
    const products = Array.from({ length: PER_READ * 2 + 5 }, (_, i) => product(i))
    const pool = await readPool(fakeQuery({ products }) as never, { regionId: "reg_1", currency: "usd", channelId: "sc_1" })
    expect(pool).toHaveLength(PER_READ * 2 + 5)
    expect(pool.some((c) => c.variant_id === `var_${PER_READ * 2 + 4}`)).toBe(true)
  })
})

describe("readCartTip", () => {
  it("finds a candidate that sits beyond the first 150 products", async () => {
    const products = Array.from({ length: PER_READ + 3 }, (_, i) => product(i, i < PER_READ ? { variants: [{ ...product(i).variants[0], calculated_price: { ...product(i).variants[0].calculated_price, calculated_amount: 99 } }] } : {}))
    const { tip } = await readCartTip(scope(fakeQuery({ products })), "cart_1")
    expect(tip?.variant_id).toBe(`var_${PER_READ}`)
  })
  it("reads the pool once per channel and region for repeated requests, but the chosen item fresh each time", async () => {
    const calls: any[] = []
    const q = fakeQuery({ products: [product(1)], calls })
    await readCartTip(scope(q), "cart_1")
    await readCartTip(scope(q), "cart_1")
    const poolReads = calls.filter((c) => c.entity === "product" && c.pagination && !c.filters.variants).length
    const freshReads = calls.filter((c) => c.entity === "product" && c.filters.variants).length
    expect(poolReads).toBe(1)
    expect(freshReads).toBe(2)
  })
  it("uses the fresh stock of the chosen item, not the cached count", async () => {
    const q = fakeQuery({ products: [product(1)] })
    expect((await readCartTip(scope(q), "cart_1")).tip?.variant_id).toBe("var_1")
    ;(getWholeLineAvailability as jest.Mock).mockImplementation(async (_q: unknown, i: { variant_ids: string[] }) => Object.fromEntries(i.variant_ids.map((v) => [v, { availability: 0 }])))
    expect((await readCartTip(scope(q), "cart_1")).tip).toBeNull()
  })
  it("gives no tip to a customer in a group, and skips a candidate sharing stock with a cart line", async () => {
    expect((await readCartTip(scope(fakeQuery({ products: [product(1)], group: true })), "cart_1")).tip).toBeNull()
    clearTipPools()
    expect((await readCartTip(scope(fakeQuery({ products: [product(1)], lineInv: ["inv_var_1"] })), "cart_1")).tip).toBeNull()
  })
})

describe("reads per case and the reach of a tip", () => {
  const count = (calls: any[]) => {
    const by: Record<string, number> = {}
    for (const c of calls) by[c.entity] = (by[c.entity] ?? 0) + 1
    return by
  }
  async function warm(products: any[]) {
    await readCartTip(scope(fakeQuery({ products })), "cart_1")
  }

  it("far from a tier: stops after settings, cart, pool (cached) and tiers, with no promotion, product or variant read", async () => {
    await warm([product(1)])
    const calls: any[] = []
    const answer = await readCartTip(scope(fakeQuery({ products: [product(1)], itemTotal: 60, shipping: 12.99, calls })), "cart_1")
    expect(answer).toEqual({ tip: null, reach_cents: 1200 })
    expect(count(calls)).toEqual({ cart: 1, shipping_option: 1 })
  })

  it("near a tier but no candidate can lower shipping: no pool read, no line reads", async () => {
    await warm([product(1, { variants: [{ ...product(1).variants[0], calculated_price: { calculated_amount: 3, currency_code: "usd", is_calculated_price_tax_inclusive: true } }] })])
    const calls: any[] = []
    // $90 + $3 = $93 is still under $99.
    const answer = await readCartTip(scope(fakeQuery({ products: [product(1)], calls })), "cart_1")
    expect(answer.tip).toBeNull()
    expect(count(calls)).toEqual({ cart: 1, shipping_option: 1 })
  })

  it("an empty pool has reach 0 and the cart asks nothing more", async () => {
    const calls: any[] = []
    const answer = await readCartTip(scope(fakeQuery({ products: [], calls })), "cart_1")
    expect(answer).toEqual({ tip: null, reach_cents: 0 })
    expect(calls.map((c) => c.entity)).not.toContain("shipping_option")
  })

  it("with a tip: one promotion read for several carts within seconds, and the chosen item is read fresh", async () => {
    const calls: any[] = []
    const q = fakeQuery({ products: [product(1)], calls })
    const a = await readCartTip(scope(q), "cart_1")
    expect(a.tip?.variant_id).toBe("var_1")
    expect(a.reach_cents).toBe(1200)
    await readCartTip(scope(q), "cart_1")
    // cart x2, tiers x2, promotion x1 (cached), line products x2, line variants x2, fresh product x2, fresh variants x2 and prices
    const by = count(calls)
    expect(by.promotion).toBe(1)
    expect(by.cart).toBe(2)
    expect(by.shipping_option).toBe(2)
    // pool: 1 paged read once; per request: line products 1 + fresh item 1
    expect(by.product).toBe(1 + 2 + 2)
  })

  it("a tip's size words come from the denomination, not a bare variant title", async () => {
    const p = product(1, { subtitle: "Starter kit battery", metadata: { unit: "units" }, variants: [{ ...product(1).variants[0], title: "Default variant", metadata: { denomination: 1 } }] })
    const { tip } = await readCartTip(scope(fakeQuery({ products: [p] })), "cart_1")
    expect(tip?.size_label).toBe("Starter kit battery · 1 unit")
  })
})

describe("a cart with no shipping method yet (before the checkout was opened)", () => {
  const one = async () => ["so_1"]

  it("prices the shipping from the one option the cart would get, and promises the total with that shipping before and after", async () => {
    const { tip, reach_cents } = await readCartTip(scope(fakeQuery({ products: [product(1)], noMethod: true })), "cart_1", one)
    expect(reach_cents).toBe(1200)
    // $90 + $12.99 shipping now; $102 + $3.99 after: the total goes up $3.00 (12.00 more goods, 9.00 less shipping).
    expect(tip).toMatchObject({
      variant_id: "var_1", price_cents: 1200, shipping_from_cents: 1299, shipping_to_cents: 399,
      total_now_cents: 10299, total_after_cents: 10599, total_change_cents: 300,
      // the cart on screen holds no shipping yet: its total is the items only
      cart_total_cents: 9000,
    })
  })

  it("the promised total is the store's own tier rule, to the cent, wherever the cart stands", async () => {
    for (const items of [90, 95, 98, 98.5]) {
      const { tip } = await readCartTip(scope(fakeQuery({ products: [product(1)], noMethod: true, itemTotal: items })), "cart_1", one)
      const after = totalAfterAdding({ currency_code: "usd", item_total_cents: Math.round(items * 100), shipping_cents: 1299 } as never, [
        { currency_code: "usd", amount: 12.99, price_rules: [] },
        { currency_code: "usd", amount: 3.99, price_rules: [{ attribute: "item_total", operator: "gte", value: "99" }, { attribute: "item_total", operator: "lt", value: "149" }] },
      ] as never, 1200)
      expect(tip?.total_after_cents).toBe(after?.total)
      expect(tip?.total_change_cents).toBe((after?.total ?? 0) - (Math.round(items * 100) + 1299))
      clearTipPools()
    }
  })

  it("no tip with no option or with several options: only exactly one is the cart's shipping", async () => {
    expect((await readCartTip(scope(fakeQuery({ products: [product(1)], noMethod: true })), "cart_1", async () => [])).tip).toBeNull()
    clearTipPools()
    expect((await readCartTip(scope(fakeQuery({ products: [product(1)], noMethod: true })), "cart_1", async () => ["so_1", "so_2"])).tip).toBeNull()
    clearTipPools()
    expect((await readCartTip(scope(fakeQuery({ products: [product(1)], noMethod: true })), "cart_1", async () => { throw new Error("boom") })).tip).toBeNull()
  })

  it("no tip when the cart's total is not just its items (some other rule is in play)", async () => {
    const q = fakeQuery({ products: [product(1)], noMethod: true, total: 85 })
    expect((await readCartTip(scope(q), "cart_1", one)).tip).toBeNull()
  })

  it("never writes: the only shipping read is the option's prices, and the other refusals still apply", async () => {
    const calls: any[] = []
    await readCartTip(scope(fakeQuery({ products: [product(1)], noMethod: true, calls })), "cart_1", one)
    expect(calls.every((c) => typeof c.entity === "string" && !("data" in c))).toBe(true)
    clearTipPools()
    expect((await readCartTip(scope(fakeQuery({ products: [product(1)], noMethod: true, group: true })), "cart_1", one)).tip).toBeNull()
  })

  it("far from a tier it reads no more than a cart that has its method, and the option list is kept between requests", async () => {
    let lists = 0
    const lister = async () => { lists += 1; return ["so_1"] }
    await readCartTip(scope(fakeQuery({ products: [product(1)], noMethod: true })), "cart_1", lister)
    const calls: any[] = []
    const answer = await readCartTip(scope(fakeQuery({ products: [product(1)], noMethod: true, itemTotal: 60, calls })), "cart_1", lister)
    expect(answer).toEqual({ tip: null, reach_cents: 1200 })
    expect(calls.map((c) => c.entity)).toEqual(["cart", "shipping_option"])
    expect(lists).toBe(1)
  })

  it("a cart with a method never asks which option it would get", async () => {
    const lister = jest.fn(async () => ["so_1"])
    await readCartTip(scope(fakeQuery({ products: [product(1)] })), "cart_1", lister)
    expect(lister).not.toHaveBeenCalled()
  })
})
