import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { loadProducts, loadProductStock, toProductRecord } from "../load-products"

const WAREHOUSE = "sloc_warehouse"

const product = {
  id: "prod_1",
  handle: "example-flower",
  title: "Example flower",
  thumbnail: "https://cdn.example.com/a.jpg",
  metadata: {},
  categories: [],
  variants: [
    {
      sku: "EX-1",
      inventory_items: [
        {
          inventory: {
            id: "iitem_1",
            location_levels: [
              { location_id: WAREHOUSE, stocked_quantity: 5, reserved_quantity: 1 },
              { location_id: "sloc_other", stocked_quantity: 40, reserved_quantity: 0 },
            ],
          },
        },
      ],
    },
  ],
  strain_profile: null,
}

// A container whose query graph answers the product read and the stock-location lookup.
function containerWith(warehouses: Array<{ id: string; name: string }>): MedusaContainer {
  const graph = async (args: { entity: string }) =>
    args.entity === "stock_location" ? { data: warehouses } : { data: [product] }
  return {
    resolve: (key: string) => {
      if (key === ContainerRegistrationKeys.QUERY) return { graph }
      throw new Error(`unexpected ${key}`)
    },
  } as unknown as MedusaContainer
}

describe("loadProducts available stock", () => {
  it("counts only the Rapidfire Warehouse level, never stock at another location", async () => {
    const [loaded] = await loadProducts(containerWith([{ id: WAREHOUSE, name: "Rapidfire Warehouse" }]), ["prod_1"])
    expect(loaded.available_total).toBe(4)
  })

  it("reports stock as unknown when the warehouse does not exist", async () => {
    const [loaded] = await loadProducts(containerWith([]), ["prod_1"])
    expect(loaded.available_total).toBeNull()
  })
})

describe("catalog summaries avoid inventory graph hydration", () => {
  it.each([50, 577])("reads %i products in one base page without inventory or warehouse reads", async (count) => {
    const graph = jest.fn(async ({ entity }: any) => ({ data: entity === "product" ? Array.from({ length: count }, (_, i) => ({ ...product, id: `prod_${i}` })) : [] }))
    const container = { resolve: () => ({ graph }) } as unknown as MedusaContainer
    const loaded = await loadProducts(container, undefined, { inventory: false })
    expect(loaded).toHaveLength(count)
    expect(loaded.every((row) => row.available_total === null)).toBe(true)
    expect(graph).toHaveBeenCalledTimes(2)
    expect(graph.mock.calls[0][0].fields.some((field: string) => field.startsWith("categories"))).toBe(false)
    expect(graph.mock.calls[0][0].fields.some((field: string) => field.includes("inventory_items"))).toBe(false)
  })
})

it("hydrates stock for the selected page in one batch without changing summary records", async () => {
  const page = Array.from({ length: 50 }, (_, i) => toProductRecord({ ...product, id: `prod_${i}` }, null))
  const graph = jest.fn(async (args: any) => args.entity === "stock_location" ? { data: [{ id: WAREHOUSE, name: "Rapidfire Warehouse" }] } : { data: page.map((row) => ({ ...product, id: row.id })) })
  const container = { resolve: () => ({ graph }) } as unknown as MedusaContainer
  const result = await loadProductStock(container, page)
  expect(result.every((row) => row.available_total === 4)).toBe(true)
  expect(page.every((row) => row.available_total === null)).toBe(true)
  expect(graph).toHaveBeenCalledTimes(2)
  expect(graph.mock.calls.find(([args]) => args.entity === "product")?.[0].filters).toEqual({ id: page.map((row) => row.id) })
  graph.mockClear()
  expect(await loadProductStock(container, [])).toEqual([])
  expect(graph).not.toHaveBeenCalled()
})

it("reads category membership separately and limits that batch to the selected products", async () => {
  const category = { id: "pcat_example", name: "Accessories", handle: "accessories" }
  const graph = jest.fn(async (args: any) => ({ data: args.entity === "product_category" ? [{ ...category, products: [{ id: product.id }] }] : [{ ...product, categories: undefined }] }))
  const container = { resolve: () => ({ graph }) } as unknown as MedusaContainer
  const [loaded] = await loadProducts(container, undefined, { handle: product.handle, inventory: false })
  expect(loaded.categories).toEqual([category.name])
  expect(loaded.category_ids).toEqual([category.id])
  expect(loaded.category_handles).toEqual([category.handle])
  expect(graph.mock.calls[1][0].filters).toEqual({ products: { id: [product.id] } })
})

it("loads commerce facts with the summary batch and keeps them internal to that opt-in read", async () => {
  const raw = { ...product, images: [{ url: "https://cdn.example.com/photo.jpg", metadata: { alt: "Example" } }], variants: [{ id: "variant_one", title: "Example", sku: "EX-1", price_set: { id: "pset_one" } }] }
  const graph = jest.fn(async (args: any) => ({ data: args.entity === "product" ? [raw] : args.entity === "product_image" ? raw.images.map((image) => ({ ...image, product_id: raw.id })) : [] }))
  const container = { resolve: () => ({ graph }) } as unknown as MedusaContainer
  const [loaded] = await loadProducts(container, undefined, { inventory: false, commerce: true })
  expect(loaded.commerce).toEqual({ images: raw.images, variants: raw.variants, description: null, sales_channel_ids: [] })
  expect(graph.mock.calls[0][0].fields).not.toContain("variants.price_set.id")
  expect(graph.mock.calls[0][0].fields).not.toContain("images.url")
  expect(graph.mock.calls.find(([args]) => args.entity === "product_image")?.[0]).toMatchObject({
    fields: ["id", "product_id", "url", "metadata"], filters: { product_id: [raw.id] },
  })
})
