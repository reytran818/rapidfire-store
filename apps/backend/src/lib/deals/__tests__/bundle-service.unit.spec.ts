import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { addToCartWorkflow } from "@medusajs/medusa/core-flows"
import { DEALS_MODULE } from "../../../modules/deals"
import { addBundleToCart, prepareBundle, removeBundleFromCart } from "../bundle-service"
import type { DealConfig } from "../config"

// Cart workflows are outside prepareBundle and must never load a database for this unit suite.
jest.mock("@medusajs/medusa/core-flows", () => ({
  addToCartWorkflow: jest.fn(),
  deleteLineItemsWorkflow: jest.fn(),
}))

function setup(fixedCents: number | null) {
  const warn = jest.fn()
  const graph = jest.fn(async ({ entity }: { entity: string }) => {
    if (entity === "sales_channel_locations" || entity === "product_variant_inventory_items") return { data: [] }
    if (entity === "product_category") return { data: [{ id: "cat_extracts" }] }
    if (entity === "product_sales_channel") return { data: [{ product_id: "product_a" }] }
    if (entity === "product") return { data: [{
      id: "product_a",
      handle: "example-product",
      title: "Example product",
      categories: [{ handle: "extracts" }],
      variants: [{
        id: "variant_a",
        title: "1g",
        metadata: { denomination: 1 },
        manage_inventory: false,
        calculated_price: { calculated_amount: 20 },
      }],
    }] }
    throw new Error(`Unexpected query: ${entity}`)
  })
  const services: Record<string, unknown> = {
    [ContainerRegistrationKeys.QUERY]: { graph },
    [ContainerRegistrationKeys.LOGGER]: { warn },
    [DEALS_MODULE]: { getSettings: async () => ({ deal_max_saving_percent: 40 }) },
  }
  const container = { resolve<T>(key: string): T {
    if (!(key in services)) throw new Error(`Unexpected service: ${key}`)
    return services[key] as T
  } }
  const deal: DealConfig = {
    id: "deal_example",
    title: "Example bundle",
    status: "active",
    category_handles: ["extracts"],
    variations: [{ total_units: 3, denomination_per_unit: 1, unit_label: "g", fixed_price_cents: fixedCents }],
    default_variation_index: 0,
    max_per_strain: 3,
    sort_order: 0,
  }
  const prepare = () => prepareBundle(container, {
    deal,
    variationIndex: 0,
    selections: [{ product_id: "product_a", quantity: 3 }],
    ctx: { region_id: "reg_example", sales_channel_id: "sc_example", currency_code: "usd" },
  })
  return { prepare, warn, graph, deal }
}

describe("prepareBundle fixed-price assessment wiring", () => {
  it.each([0, -1])("refuses fixed price %s with a shopper-readable pricing error", async (fixedCents) => {
    const w = setup(fixedCents)
    await expect(w.prepare()).rejects.toThrow("This deal cannot be priced right now. Please choose different items or another deal.")
    expect(w.warn).toHaveBeenCalledWith(expect.stringContaining("more than $0"))
  })

  it.each([6000, 9000])("logs fixed price %s at or above the actual picks' total and charges only that total", async (fixedCents) => {
    const w = setup(fixedCents)
    const out = await w.prepare()
    expect(out).toMatchObject({ total_cents: 6000, list_cents: 6000, savings_cents: 0 })
    expect(out.lines.reduce((sum, line) => sum + line.quantity * line.unit_cents, 0)).toBe(6000)
    expect(w.warn).toHaveBeenCalledWith(expect.stringContaining("at or above the regular total"))
    expect(w.graph).toHaveBeenCalledTimes(5)
  })

  it.each([4000, 1000])("honours a valid fixed price %s including a large-saving warning", async (fixedCents) => {
    const w = setup(fixedCents)
    const out = await w.prepare()
    expect(out.total_cents).toBe(fixedCents)
    expect(out.lines.reduce((sum, line) => sum + line.quantity * line.unit_cents, 0)).toBe(fixedCents)
    expect(w.warn).toHaveBeenCalledTimes(fixedCents === 1000 ? 1 : 0)
  })

  it("keeps the calculated-price path buyable without a fixed price", async () => {
    const w = setup(null)
    expect(await w.prepare()).toMatchObject({ total_cents: 6000, list_cents: 6000 })
    expect(w.warn).not.toHaveBeenCalled()
  })
})

describe("bundle cart notices", () => {
  function container(items: Array<Record<string, unknown>>) {
    const services: Record<string, unknown> = {
      [ContainerRegistrationKeys.QUERY]: { graph: async () => ({ data: [{ id: "cart_example", items }] }) },
      [DEALS_MODULE]: { listDeals: async () => [{ id: "deal_example", status: "active" }] },
      [Modules.LOCKING]: { execute: async (_key: string, job: () => Promise<unknown>) => job() },
    }
    return { resolve: (key: string) => services[key] } as never
  }

  it("names the cart when the bundle limit is reached", async () => {
    const items = Array.from({ length: 5 }, (_, index) => ({ id: `item_${index}`, metadata: { bundle: { instance_id: `bundle_${index}` } } }))
    await expect(addBundleToCart(container(items), {
      cartId: "cart_example", dealId: "deal_example", variationIndex: 0, selections: [],
    })).rejects.toThrow("A cart can hold at most 5 deal bundles")
  })

  it("names the cart when a bundle is missing", async () => {
    await expect(removeBundleFromCart(container([]), "cart_example", "bundle_missing")).rejects.toThrow("That bundle is not in your cart")
  })
})

describe("what has to happen before a bundle goes into the cart", () => {
  const steps: string[] = []
  function add(quantity: number, beforeAdding: () => Promise<void>) {
    const { graph, deal } = setup(null)
    const services: Record<string, unknown> = {
      [ContainerRegistrationKeys.QUERY]: { graph: async (input: { entity: string }) => (["cart", "store", "region"].includes(input.entity) ? { data: [{ id: `${input.entity}_example`, items: [], currency_code: "usd" }] } : graph(input)) },
      [ContainerRegistrationKeys.LOGGER]: { warn: jest.fn() },
      [DEALS_MODULE]: { listDeals: async () => [deal], getSettings: async () => ({ deal_max_saving_percent: 40 }) },
      [Modules.LOCKING]: { execute: async (_key: string, job: () => Promise<unknown>) => job() },
    }
    return addBundleToCart({ resolve: (key: string) => services[key] } as never, {
      cartId: "cart_example", dealId: "deal_example", variationIndex: 0, selections: [{ product_id: "product_a", quantity }], salesChannelId: "sc_example",
    }, beforeAdding)
  }
  beforeEach(() => {
    process.env.AGE_VERIFICATION_SECRET = "test-secret"
    steps.length = 0
    jest.mocked(addToCartWorkflow).mockReset().mockReturnValue({ run: async () => { steps.push("added") } } as never)
  })
  afterEach(() => { delete process.env.AGE_VERIFICATION_SECRET })
  const before = async () => { await Promise.resolve(); steps.push("before") }

  it("is done once the pick is good, and never for one that is refused", async () => {
    await expect(add(2, before)).rejects.toThrow()
    expect(steps).toEqual([])
    await expect(add(3, before)).resolves.toMatchObject({ total_cents: 6000 })
    expect(steps).toEqual(["before", "added"])
  })

  it("keeps the bundle out when it fails", async () => {
    await expect(add(3, async () => { throw new Error("This cart was ordered already.") })).rejects.toThrow("This cart was ordered already.")
    expect(steps).toEqual([])
  })
})
