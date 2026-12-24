import { publicMetadataBody, publicMetadataResponse } from "../public-metadata"

const productMeta = {
  unit: "g", net_weight: 3.5, net_weight_unit: "g", pack_size: 5, product_type: "flower",
  published_at: "2026-01-01", product_photo_dimensions: { url: "u", width: 1, height: 1 },
  legacy_id: "x", low_stock_threshold: 5, reorder_pack_size: 10, description_source: "generated-v1",
  description_generated_at: "t", description_convex_hash: "h", subtitle_convex_hash: "h", sale_price: 10,
}
const variantMeta = { denomination: "0.125oz", popular: true, sale_price: 10, low_stock_threshold: 2, description_x_hash: "h" }

describe("publicMetadataBody", () => {
  it("allow-lists product and variant metadata on a product list", () => {
    const out: any = publicMetadataBody({
      products: [{ id: "p", metadata: productMeta, variants: [{ id: "v", metadata: variantMeta }] }], count: 1,
    })
    expect(Object.keys(out.products[0].metadata).sort()).toEqual(
      ["net_weight", "net_weight_unit", "pack_size", "product_type", "product_photo_dimensions", "published_at", "unit"].sort()
    )
    expect(out.products[0].variants[0].metadata).toEqual({ denomination: "0.125oz", popular: true })
  })

  it("covers variants responses, cart and order lines (items.variant.product)", () => {
    const line = { id: "li", metadata: { bundle: { instance_id: "b" } }, variant: { metadata: variantMeta, product: { metadata: productMeta } } }
    const out: any = publicMetadataBody({ cart: { metadata: { age_verification: 1 }, items: [line] }, variants: [{ metadata: variantMeta }] })
    expect(out.cart.items[0].metadata).toEqual({ bundle: { instance_id: "b" } })
    expect(out.cart.metadata).toEqual({ age_verification: 1 })
    expect(out.cart.items[0].variant.metadata).toEqual({ denomination: "0.125oz", popular: true })
    expect(out.cart.items[0].variant.product.metadata).not.toHaveProperty("low_stock_threshold")
    expect(out.cart.items[0].variant.product.metadata).toHaveProperty("unit", "g")
    expect(out.variants[0].metadata).toEqual({ denomination: "0.125oz", popular: true })
  })

  it("keeps public category and image keys, order metadata and null metadata", () => {
    const body = { product: { metadata: null, categories: [{ metadata: { hero_image: "h", brands: [] } }], images: [{ metadata: { alt: "a" } }] }, order: { metadata: { legacy_order_id: "1" } } }
    expect(publicMetadataBody(body)).toEqual(body)
  })

  it("returns the same object when nothing changes", () => {
    const body = { products: [{ metadata: { unit: "g" } }] }
    expect(publicMetadataBody(body)).toBe(body)
  })
})

it("wraps res.json", () => {
  const sent = jest.fn()
  const res: any = { json: sent }
  const next = jest.fn()
  publicMetadataResponse({} as any, res, next)
  res.json({ product: { metadata: { sale_price: 1, unit: "g" } } })
  expect(sent).toHaveBeenCalledWith({ product: { metadata: { unit: "g" } } })
  expect(next).toHaveBeenCalled()
})

// Category, collection, tag, type and image metadata (lane category-metadata-public).
const categoryMeta = {
  hero_image: "https://cdn.example.com/flower.webp", highlight: "Top shelf", brands: [{ slug: "b", name: "B" }],
  hero_image_dimensions: { url: "https://cdn.example.com/flower.webp", width: 2400, height: 1000 },
  tiers: [{ slug: "t", name: "T" }], subcategories: [{ slug: "s", name: "S" }],
  legacy_id: "cat_legacy", bases: [], benefits: [], denominations: ["1g"], units: ["g"], strain_types: ["indica"],
  hero_image_demo_store: { source: "secret-hash" }, unknown_key: 1,
}
const PUBLIC_CATEGORY = ["brands", "hero_image", "hero_image_dimensions", "highlight", "subcategories", "tiers"]

describe("category metadata allow-list", () => {
  it("filters list and retrieve responses and drops unknown keys", () => {
    const out: any = publicMetadataBody({ product_categories: [{ id: "c", metadata: categoryMeta }], count: 1 })
    expect(Object.keys(out.product_categories[0].metadata).sort()).toEqual(PUBLIC_CATEGORY)
    const one: any = publicMetadataBody({ product_category: { id: "c", metadata: categoryMeta } })
    expect(Object.keys(one.product_category.metadata).sort()).toEqual(PUBLIC_CATEGORY)
    expect(JSON.stringify(one)).not.toMatch(/legacy|secret-hash|hero_image_demo_store|denominations|unknown_key/)
  })

  it("filters parent and child trees and categories nested in products, carts and orders", () => {
    const body = {
      product_category: { metadata: categoryMeta, parent_category: { metadata: categoryMeta, parent_category: { metadata: categoryMeta } },
        category_children: [{ metadata: categoryMeta, category_children: [{ metadata: categoryMeta }] }],
        products: [{ metadata: productMeta, categories: [{ metadata: categoryMeta }] }] },
      products: [{ categories: [{ metadata: categoryMeta, parent_category: { metadata: categoryMeta } }] }],
      cart: { items: [{ variant: { product: { categories: [{ metadata: categoryMeta }] } } }] },
    }
    const text = JSON.stringify(publicMetadataBody(body))
    expect(text).not.toMatch(/cat_legacy|secret-hash|denominations|strain_types|unknown_key|low_stock_threshold/)
    expect(text.match(/"hero_image"/g)).toHaveLength(9)
  })

  it("does not mutate shared or cached objects", () => {
    const shared = { id: "c", metadata: { ...categoryMeta } }
    const body = { product_categories: [shared], products: [{ categories: [shared] }] }
    const frozen = JSON.stringify(body)
    const out: any = publicMetadataBody(body)
    expect(JSON.stringify(body)).toBe(frozen)
    expect(shared.metadata).toHaveProperty("legacy_id")
    expect(out.product_categories[0]).not.toBe(shared)
  })

  it("keeps a category whose metadata is already public by identity, and null metadata", () => {
    const body = { product_categories: [{ metadata: { tiers: [] } }, { metadata: null }] }
    expect(publicMetadataBody(body)).toBe(body)
  })

  it("strips collection, tag and type metadata the storefront never reads", () => {
    const out: any = publicMetadataBody({
      collections: [{ metadata: { x: 1 } }], collection: { metadata: { x: 1 } },
      product_tags: [{ metadata: { x: 1 } }], product_tag: { metadata: { x: 1 } },
      product_types: [{ metadata: { x: 1 } }], product_type: { metadata: { x: 1 } },
      product: { collection: { metadata: { x: 1 } }, tags: [{ metadata: { x: 1 } }], type: { metadata: { x: 1 } } },
    })
    expect(JSON.stringify(out)).not.toMatch(/"x"/)
  })

  it("keeps only alt on product and variant images", () => {
    const image = { url: "u", metadata: { alt: "A jar", alt_hash: "h", alt_source: "staff" } }
    const out: any = publicMetadataBody({ product: { images: [image], variants: [{ images: [image] }] } })
    expect(out.product.images[0].metadata).toEqual({ alt: "A jar" })
    expect(out.product.variants[0].images[0].metadata).toEqual({ alt: "A jar" })
  })

  it("leaves type, tags and images outside a product untouched (opaque provider and cart data)", () => {
    const body = { cart: { metadata: { tags: [{ metadata: { k: 1 } }] }, payment_collection: { payment_sessions: [{ data: { type: { metadata: { k: 1 } }, images: [{ metadata: { k: 1 } }] } }] } } }
    expect(publicMetadataBody(body)).toBe(body)
  })
})
