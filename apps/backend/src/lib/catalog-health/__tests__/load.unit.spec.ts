import { loadHealthProducts } from "../load"
import { loadProducts, toProductRecord } from "../../../workflows/lab-data/load-products"

jest.mock("../../../workflows/lab-data/load-products", () => ({ ...jest.requireActual("../../../workflows/lab-data/load-products"), loadProducts: jest.fn() }))
jest.mock("../../../api/admin/lab-data/helpers", () => ({ appliedCoaProductIds: async () => new Set() }))
jest.mock("../../inventory/settle", () => ({ dbOf: () => ({}), warehouseId: async () => null }))

it.each([1, 577])("loads base USD prices for %i products in one batch, without hydrating sale-list graphs", async (count) => {
  const products = Array.from({ length: count }, (_, i) => ({ id: `prod_${i}`, handle: `product-${i}`, title: "Example", status: "published" }))
  jest.mocked(loadProducts).mockImplementation(async (_scope, _ids, options) => products.map((row) => ({
    ...toProductRecord(row, null),
    ...(options?.commerce ? { commerce: { description: "A description.", sales_channel_ids: ["sc_default"], images: [], variants: [{ id: `variant_${row.id}`, title: "Example" }] } } : {}),
  })))
  const graph = jest.fn(async () => ({ data: products.map((row) => ({ variant_id: `variant_${row.id}`, price_set_id: `pset_${row.id}` })) }))
  const listPrices = jest.fn(async () => products.map((row) => ({ price_set_id: `pset_${row.id}`, amount: 7, currency_code: "usd", price_list_id: null })))
  const container: any = { resolve: (key: string) => key === "query" ? { graph } : key === "pricing" ? { listPrices } : null }
  const health = await loadHealthProducts(container)
  expect(health).toHaveLength(count)
  expect(health.every((row) => row.variants[0].usd_price === 7)).toBe(true)
  expect(listPrices).toHaveBeenCalledTimes(1)
  expect(listPrices).toHaveBeenCalledWith({ price_set_id: products.map((row) => `pset_${row.id}`), currency_code: "usd" }, expect.objectContaining({ take: null }))
  // one price-set link read, whatever the product count, plus the single store read for the default sales channel
  expect(graph).toHaveBeenCalledTimes(2)
  expect(graph).toHaveBeenCalledWith(expect.objectContaining({ entity: "product_variant_price_set", fields: ["variant_id", "price_set_id"] }))
})

it("ignores sale and override list prices in code, whatever the pricing filter does with a null price list", async () => {
  jest.mocked(loadProducts).mockImplementation(async (_scope, _ids, options) => [{
    ...toProductRecord({ id: "prod_a", handle: "a", title: "Example", status: "published" }, null),
    ...(options?.commerce ? { commerce: { description: "A description.", sales_channel_ids: ["sc_default"], images: [], variants: [{ id: "variant_a", title: "Example" }, { id: "variant_b", title: "Other" }] } } : {}),
  }])
  const graph = jest.fn(async () => ({ data: [{ variant_id: "variant_a", price_set_id: "pset_a" }, { variant_id: "variant_b", price_set_id: "pset_b" }] }))
  // pset_a has a sale price and a base price; pset_b has only a sale price, so it has no base price at all.
  const listPrices = jest.fn(async () => [
    { price_set_id: "pset_a", amount: 5, currency_code: "usd", price_list_id: "plist_sale" },
    { price_set_id: "pset_a", amount: 9, currency_code: "usd", price_list_id: null },
    { price_set_id: "pset_b", amount: 4, currency_code: "usd", price_list_id: "plist_sale" },
  ])
  const container: any = { resolve: (key: string) => key === "query" ? { graph } : key === "pricing" ? { listPrices } : null }
  const [health] = await loadHealthProducts(container)
  expect(health.variants.find((v: any) => v.id === "variant_a")?.usd_price).toBe(9)
  expect(health.variants.find((v: any) => v.id === "variant_b")?.usd_price ?? null).toBeNull()
})

it("treats a price row without a price_list_id value as unknown, never as a base price", async () => {
  jest.mocked(loadProducts).mockImplementation(async (_scope, _ids, options) => [{
    ...toProductRecord({ id: "prod_a", handle: "a", title: "Example", status: "published" }, null),
    ...(options?.commerce ? { commerce: { description: "A description.", sales_channel_ids: ["sc_default"], images: [], variants: [{ id: "variant_a", title: "Example" }] } } : {}),
  }])
  const graph = jest.fn(async () => ({ data: [{ variant_id: "variant_a", price_set_id: "pset_a" }] }))
  const listPrices = jest.fn(async () => [{ price_set_id: "pset_a", amount: 5, currency_code: "usd" }])
  const container: any = { resolve: (key: string) => key === "query" ? { graph } : key === "pricing" ? { listPrices } : null }
  const [health] = await loadHealthProducts(container)
  expect(health.variants[0].usd_price ?? null).toBeNull()
})

it("reads description and sales channels: a product outside the store's default channel is not in_sales_channel", async () => {
  jest.mocked(loadProducts).mockImplementation(async () => [
    { ...toProductRecord({ id: "prod_in", handle: "in", title: "In", status: "published" }, null), commerce: { description: "Text.", sales_channel_ids: ["sc_default"], images: [], variants: [] } },
    { ...toProductRecord({ id: "prod_out", handle: "out", title: "Out", status: "published" }, null), commerce: { description: "  ", sales_channel_ids: ["sc_other"], images: [], variants: [] } },
    { ...toProductRecord({ id: "prod_none", handle: "none", title: "None", status: "draft" }, null), commerce: { description: null, sales_channel_ids: [], images: [], variants: [] } },
  ])
  const graph = jest.fn(async ({ entity }: { entity: string }) => ({ data: entity === "store" ? [{ default_sales_channel_id: "sc_default" }] : [] }))
  const container: any = { resolve: (key: string) => key === "query" ? { graph } : key === "pricing" ? { listPrices: async () => [] } : null }
  const rows = await loadHealthProducts(container)
  const by = Object.fromEntries(rows.map((r) => [r.id, r]))
  expect(by.prod_in).toMatchObject({ in_sales_channel: true, has_description: true })
  expect(by.prod_out).toMatchObject({ in_sales_channel: false, has_description: false })
  expect(by.prod_none).toMatchObject({ in_sales_channel: false, has_description: false })
})

it("a base price bound to a rule or a quantity tier is not the size's regular price", async () => {
  jest.mocked(loadProducts).mockImplementation(async (_scope, _ids, options) => [{
    ...toProductRecord({ id: "prod_a", handle: "a", title: "Example", status: "published" }, null),
    ...(options?.commerce ? { commerce: { description: "A description.", sales_channel_ids: ["sc_default"], images: [], variants: [{ id: "variant_a", title: "Example" }, { id: "variant_b", title: "Other" }] } } : {}),
  }])
  const graph = jest.fn(async () => ({ data: [{ variant_id: "variant_a", price_set_id: "pset_a" }, { variant_id: "variant_b", price_set_id: "pset_b" }] }))
  const listPrices = jest.fn(async () => [
    { price_set_id: "pset_a", amount: 12, currency_code: "usd", price_list_id: null, rules_count: 1, min_quantity: null, max_quantity: null },
    { price_set_id: "pset_a", amount: 20, currency_code: "usd", price_list_id: null, rules_count: 0, min_quantity: null, max_quantity: null },
    { price_set_id: "pset_b", amount: 9, currency_code: "usd", price_list_id: null, rules_count: 0, min_quantity: 10, max_quantity: null },
  ])
  const container: any = { resolve: (key: string) => key === "query" ? { graph } : key === "pricing" ? { listPrices } : null }
  const [health] = await loadHealthProducts(container)
  expect(health.variants.find((v: any) => v.id === "variant_a")?.usd_price).toBe(20)
  expect(health.variants.find((v: any) => v.id === "variant_b")?.usd_price ?? null).toBeNull()
  expect(listPrices).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ select: expect.arrayContaining(["rules_count", "min_quantity", "max_quantity"]) }))
})
