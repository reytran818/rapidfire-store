import path from "node:path"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { loadCatalogForCategories } from "../catalog"
import { listBuilderProducts, prepareBundle } from "../bundle-service"
import type { DealConfig } from "../config"

jest.mock("@medusajs/medusa/core-flows", () => ({ addToCartWorkflow: jest.fn(), deleteLineItemsWorkflow: jest.fn() }))

const ctx = { region_id: "reg_example", sales_channel_id: "sc_store", currency_code: "usd" }
const deal: DealConfig = {
  id: "deal_example", title: "Example bundle", status: "active", category_handles: ["extracts"],
  variations: [{ total_units: 3, denomination_per_unit: 1, unit_label: "g", fixed_price_cents: null }],
  default_variation_index: 0, max_per_strain: 3, sort_order: 0,
}

function fixture(count = 2) {
  const products = Array.from({ length: count }, (_, i) => ({
    id: `product_${i}`, handle: `example-${i}`, title: `Example ${i}`, status: "published",
    categories: [{ handle: "extracts" }],
    variants: [{ id: `variant_${i}`, title: "1g", metadata: { denomination: 1 }, manage_inventory: true, allow_backorder: false, calculated_price: { calculated_amount: 20 } }],
  }))
  const linked = new Set(products.map((p) => p.id))
  const inventories = new Map(products.map((p) => [p.variants[0].id, {
    variant_id: p.variants[0].id, required_quantity: 1,
    inventory: { location_levels: [{ location_id: "loc_store", available_quantity: 10 }] },
  }]))
  const graph = jest.fn(async ({ entity, filters = {}, pagination = {} }: { entity: string; fields?: string[]; filters?: Record<string, any>; pagination?: Record<string, number> }) => {
    if (entity === "product_category") return { data: [{ id: "cat_extracts" }] }
    if (entity === "product_variant_inventory_items") return { data: [...inventories.values()].filter((link) => filters.variant_id.includes(link.variant_id)) }
    if (entity === "sales_channel_locations") return { data: [{ stock_location_id: "loc_store" }] }
    if (entity === "product_sales_channel") {
      const rows = filters.sales_channel_id.includes(ctx.sales_channel_id) ? [...linked].map((product_id) => ({ product_id })) : []
      return { data: rows.slice(pagination.skip ?? 0, (pagination.skip ?? 0) + (pagination.take ?? rows.length)) }
    }
    if (entity === "product") {
      const rows = products.filter((p) => !filters.id || filters.id.includes(p.id))
      return { data: rows.slice(pagination.skip ?? 0, (pagination.skip ?? 0) + (pagination.take ?? rows.length)) }
    }
    throw new Error(`Unexpected entity ${entity}`)
  })
  const container = { resolve: (key: string) => key === ContainerRegistrationKeys.QUERY ? { graph } : { getSettings: async () => ({ deal_max_saving_percent: 40 }) } } as never
  const builder = () => listBuilderProducts(container, deal, 0, ctx)
  const quote = (id = "product_0") => prepareBundle(container, { deal, variationIndex: 0, selections: [{ product_id: id, quantity: 3 }], ctx })
  return { products, linked, inventories, graph, container, builder, quote }
}

it("de-listing removes a stocked published product from the builder and rejects its quote", async () => {
  const f = fixture()
  expect((await f.builder()).map((p) => p.product_id)).toEqual(["product_0", "product_1"])
  expect(await f.quote()).toMatchObject({ total_cents: 6000 })
  f.linked.delete("product_0")
  expect((await f.builder()).map((p) => p.product_id)).toEqual(["product_1"])
  await expect(f.quote()).rejects.toThrow("One of your picks is not available")
})

it("does not return category products when the requested channel has no links", async () => {
  const f = fixture()
  f.linked.clear()
  expect(await f.builder()).toEqual([])
})

it("requires a store channel before returning category products", async () => {
  const f = fixture()
  expect(await loadCatalogForCategories(f.container, ["extracts"], { ...ctx, sales_channel_id: null })).toEqual([])
})

it("reads every membership page and product batch without truncating deals", async () => {
  const f = fixture(501)
  expect(await f.builder()).toHaveLength(501)
  const calls = f.graph.mock.calls.map(([args]) => args)
  expect(calls.filter((args) => args.entity === "product_sales_channel").map((args) => args.pagination?.skip)).toEqual([0, 500])
  expect(calls.filter((args) => args.entity === "product").map((args) => args.filters?.id.length)).toEqual([500, 1])
})

it.each(["missing links", "missing levels"])("unknown managed stock with %s is absent from builder and cannot be quoted", async (kind) => {
  const f = fixture(1)
  if (kind === "missing links") f.inventories.clear()
  else f.inventories.get("variant_0")!.inventory.location_levels = []
  expect(await f.builder()).toEqual([])
  await expect(f.quote()).rejects.toThrow("One of your picks is not available")
})

it("does not advertise products when inventory reads fail", async () => {
  const f = fixture(1)
  const original = f.graph.getMockImplementation()!
  f.graph.mockImplementation(async (args) => {
    if (args.entity === "product_variant_inventory_items") throw new Error("Stock read unavailable")
    return original(args)
  })
  await expect(f.builder()).rejects.toThrow("Stock read unavailable")
  await expect(f.quote()).rejects.toThrow("Stock read unavailable")
})

it("keeps availability unknown for a managed variant without inventory-item links", async () => {
  const f = fixture(1)
  f.inventories.clear()
  expect(await f.builder()).toEqual([])
  await expect(f.quote()).rejects.toThrow("One of your picks is not available")
  expect(f.graph).toHaveBeenCalledWith(expect.objectContaining({
    entity: "product_variant_inventory_items",
    filters: { variant_id: ["variant_0"] },
  }), expect.anything())
})

it.each(["unmanaged", "backorderable"])("explicit %s variants remain in the builder with unknown stock, but still need channel membership", async (kind) => {
  const f = fixture(1)
  f.products[0].variants[0].manage_inventory = kind !== "unmanaged"
  f.products[0].variants[0].allow_backorder = kind === "backorderable"
  f.inventories.clear()
  expect(await f.builder()).toEqual([expect.objectContaining({ product_id: "product_0", max_units: 3 })])
  f.linked.clear()
  expect(await f.builder()).toEqual([])
})

it("excludes split-location stock and caps picks at per-location kit capacity", async () => {
  const f = fixture(1)
  f.inventories.clear()
  const levels = [{ location_id: "loc_store", available_quantity: 4 }, { location_id: "loc_second", available_quantity: 3 }, { location_id: "loc_foreign", available_quantity: 100 }]
  const secondLevels = [{ location_id: "loc_second", available_quantity: 6 }]
  const original = f.graph.getMockImplementation()!
  f.graph.mockImplementation(async (args) => {
    if (args.entity === "sales_channel_locations") return { data: [{ stock_location_id: "loc_store" }, { stock_location_id: "loc_second" }] } as never
    if (args.entity === "product_variant_inventory_items") return { data: [
      { variant_id: "variant_0", required_quantity: 7, inventory: { location_levels: levels } },
      { variant_id: "variant_0", required_quantity: 2, inventory: { location_levels: secondLevels } },
    ] } as never
    return original(args)
  })
  expect(await f.builder()).toEqual([])
  await expect(f.quote()).rejects.toThrow("One of your picks is not available")
  levels[0].available_quantity = 14
  levels[1].available_quantity = 7
  expect(await f.builder()).toEqual([expect.objectContaining({ max_units: 2 })])
  await expect(f.quote()).rejects.toThrow()
  levels[0].available_quantity = 21
  expect(await f.quote()).toMatchObject({ total_cents: 6000 })
  secondLevels[0].available_quantity = 1
  expect(await f.builder()).toEqual([])
})

it("loads the fields Medusa needs to compute available quantity", async () => {
  const { BigNumber, toMikroORMEntity } = require("@medusajs/framework/utils")
  const root = path.dirname(require.resolve("@medusajs/inventory"))
  const model = require(path.join(root, "models/inventory-level")).default
  require(path.join(root, "utils/apply-decorators")).applyEntityHooks()
  const onInit = toMikroORMEntity(model).prototype.onInit
  const f = fixture(1)
  const original = f.graph.getMockImplementation()!
  f.graph.mockImplementation(async (args) => {
    if (args.entity !== "product_variant_inventory_items") return original(args)
    const fields = args.fields ?? []
    const selected = (field: string) => fields.includes("inventory.location_levels.*") || fields.includes(`inventory.location_levels.${field}`)
    const hydrated: Record<string, unknown> = {}
    for (const [field, value] of [["stocked_quantity", 21], ["reserved_quantity", 0]] as const) {
      if (selected(field)) {
        hydrated[field] = value
        hydrated[`raw_${field}`] = new BigNumber(value).raw
      }
    }
    // Use the installed ORM hook, which requires both stored quantities before computing availability.
    onInit.call(hydrated)
    return { data: [{ variant_id: "variant_0", required_quantity: 7, inventory: { location_levels: [{
      location_id: "loc_store", available_quantity: hydrated.available_quantity,
    }] } }] } as never
  })
  expect(await f.builder()).toEqual([expect.objectContaining({ product_id: "product_0", max_units: 3 })])
})
