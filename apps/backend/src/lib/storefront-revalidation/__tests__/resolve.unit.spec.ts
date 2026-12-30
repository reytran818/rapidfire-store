import { resolveChange, type GraphQuery, type GraphRow } from "../resolve"

const product = { id: "prod_a", handle: "alpha", categories: [{ id: "cat_a", handle: "flower", parent_category: { id: "cat_parent", handle: "menu" } }], strain_profile: { brands: ["brand-a"] } }
function queryWith(rows: Record<string, Partial<GraphRow>[]>) {
  return { graph: jest.fn(async ({ entity }: Parameters<GraphQuery["graph"]>[0]) => ({ data: (rows[entity] ?? []) as GraphRow[] })) }
}

it("maps prices through price sets and variants to product dependencies", async () => {
  const query = queryWith({ price: [{ id: "price_a", price_set_id: "ps_a" }], product_variant_price_set: [{ variant: { product_id: "prod_a" } }], product: [product] })
  const result = await resolveChange(query, [{ name: "pricing.price.updated", id: "price_a" }])
  expect(query.graph.mock.calls[1][0]).toEqual(expect.objectContaining({ entity: "product_variant_price_set", filters: { price_set_id: ["ps_a"] } }))
  expect(result.products).toEqual([{ id: "prod_a", handle: "alpha" }])
  expect(result.categories).toEqual(expect.arrayContaining([{ id: "cat_a", handle: "flower" }, { id: "cat_parent", handle: "menu" }]))
  expect(result.brands).toEqual(["brand-a"])
  expect(result.all).toBe(false)
})

it("maps inventory levels and reservations through kit links", async () => {
  const query = queryWith({ inventory_level: [{ inventory_item_id: "item_a" }], reservation: [{ inventory_item_id: "item_a" }], product_variant_inventory_item: [{ variant: { product_id: "prod_a" } }], product: [product] })
  for (const name of ["inventory.inventory-level.updated", "reservation-item.created"]) {
    expect((await resolveChange(query, [{ name, id: "row_a" }])).products).toEqual([{ id: "prod_a", handle: "alpha" }])
  }
})

it("falls back on deleted relations, promotions and product edits with unknown old membership", async () => {
  const query = queryWith({ product: [product] })
  for (const name of ["pricing.price.deleted", "promotion.promotion.updated", "product.updated", "product-category.updated"]) {
    expect((await resolveChange(query, [{ name, id: "row_a" }])).all).toBe(true)
  }
})

it("keeps missing products safe and bounds oversized fanout", async () => {
  const query = queryWith({ product_variant: [{ product_id: "prod_a" }], product: Array.from({ length: 51 }, (_, i) => ({ ...product, id: `prod_${i}` })) })
  const result = await resolveChange(query, [{ name: "product-variant.updated", id: "var_a" }])
  expect(result.all).toBe(true)
  expect(result.products?.length ?? 0).toBeLessThanOrEqual(50)
})

it("expires every product when an inventory link returns a to-many variant relation", async () => {
  const query = {
    graph: jest.fn(async ({ entity }: Parameters<GraphQuery["graph"]>[0]) => ({ data: {
      inventory_level: [{ id: "level_a", inventory_item_id: "item_a" }],
      product_variant_inventory_item: [{ variant: [{ product_id: "prod_a" }, { product_id: "prod_b" }] }],
      product: [product, { ...product, id: "prod_b", handle: "beta" }],
    }[entity] ?? [] })),
  } as unknown as GraphQuery
  expect((await resolveChange(query, [{ name: "inventory.inventory-level.updated", id: "level_a" }])).products.map((ref) => ref.id)).toEqual(["prod_a", "prod_b"])
})

it("resolves lab mutations through linked products and sweeps previous brand membership", async () => {
  const query = queryWith({ product_strain_profile: [{ product_id: "prod_a" }], product: [product] })
  const result = await resolveChange(query, [{ name: "strain.strain-profile.updated", id: "strain_a" }])
  expect(query.graph).toHaveBeenCalledWith(expect.objectContaining({
    entity: "product_strain_profile", filters: { strain_profile_id: ["strain_a"] },
  }))
  expect(result.products).toEqual([{ id: "prod_a", handle: "alpha" }])
  expect(result.brands).toEqual(["brand-a"])
  expect(result.all).toBe(true)
})

it("sweeps catalog caches when a deleted strain profile has lost its link", async () => {
  const query = queryWith({})
  expect((await resolveChange(query, [{ name: "strain.strain-profile.deleted", id: "strain_a" }])).all).toBe(true)
})

it("a shop settings change names its kinds and never sweeps the catalog", async () => {
  const query = queryWith({})
  const result = await resolveChange(query, [
    { name: "shop-settings.updated", id: "contact" },
    { name: "shop-settings.updated", id: "dashboard" },
    { name: "shop-settings.updated", id: "contact" },
  ])
  expect(result).toMatchObject({ all: false, products: [], categories: [], brands: [], shopSettings: ["contact", "dashboard"] })
  expect(query.graph).not.toHaveBeenCalled()
  // a catalog-only change keeps its exact shape (no shopSettings key)
  const plain = await resolveChange(queryWith({ product: [product] }), [{ name: "product.updated", id: "prod_a" }])
  expect(plain).not.toHaveProperty("shopSettings")
})
