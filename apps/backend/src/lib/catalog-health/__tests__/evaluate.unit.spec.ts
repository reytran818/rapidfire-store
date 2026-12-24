import type { CatalogIndex, IndexItem, IndexVariant } from "../../inventory/restock/types"
import { evaluateCatalogHealth, HEALTH_FLAGS, stockByVariant, type HealthProduct } from "../evaluate"

const product = (over: Partial<HealthProduct> = {}): HealthProduct => ({
  id: "p1",
  handle: "p1",
  title: "Product One",
  status: "published",
  thumbnail: "https://example.com/a.webp",
  images: [{ url: "https://example.com/a.webp", alt: "A jar of flower" }],
  brand: "acme",
  category_count: 1,
  variants: [{ id: "v1", title: "1/8", usd_price: 30, stock: "ok" }],
  lab_applicable: true,
  coa_backed: true,
  effects_ai_suggested: false,
  has_description: true,
  in_sales_channel: true,
  ...over,
})

const flagsOf = (p: HealthProduct) => evaluateCatalogHealth([p]).items[0]?.flags ?? []

describe("evaluateCatalogHealth", () => {
  it("a complete published product has no flags", () => {
    const report = evaluateCatalogHealth([product()])
    expect(report.items).toEqual([])
    expect(report.published_with_issues).toBe(0)
  })

  it("flags a missing thumbnail, an image without alt text, no brand and no category", () => {
    expect(flagsOf(product({ thumbnail: null }))).toEqual(["no_thumbnail"])
    expect(flagsOf(product({ thumbnail: "  " }))).toEqual(["no_thumbnail"])
    expect(flagsOf(product({ images: [{ url: "u", alt: null }, { url: "v", alt: "ok" }] }))).toEqual(["image_missing_alt"])
    expect(flagsOf(product({ images: [{ url: "u", alt: "  " }] }))).toEqual(["image_missing_alt"])
    expect(flagsOf(product({ brand: null }))).toEqual(["no_brand"])
    expect(flagsOf(product({ category_count: 0 }))).toEqual(["no_category"])
  })

  it("flags a published product with no sizes at all (no_sizes), and nothing else for it", () => {
    expect(flagsOf(product({ variants: [] }))).toEqual(["no_sizes"])
  })

  it("flags a size with no price, no stock or no stock level, and names the size", () => {
    const report = evaluateCatalogHealth([
      product({
        variants: [
          { id: "a", title: "1/8", usd_price: null, stock: "ok" },
          { id: "b", title: "1/4", usd_price: 0, stock: "none" },
          { id: "c", title: "1/2", usd_price: 90, stock: "no_level" },
          { id: "d", title: "oz", usd_price: 150, stock: "not_managed" },
        ],
      }),
    ])
    expect(report.items[0].flags).toEqual(["size_missing_price", "size_no_stock", "size_no_stock_level"])
    expect(report.items[0].sizes).toEqual([
      { variant_id: "a", title: "1/8", flags: ["size_missing_price"] },
      { variant_id: "b", title: "1/4", flags: ["size_missing_price", "size_no_stock"] },
      { variant_id: "c", title: "1/2", flags: ["size_no_stock_level"] },
    ])
  })

  it("lab data not backed by a certificate is flagged, and AI-suggested feelings separately; accessories are exempt", () => {
    expect(flagsOf(product({ coa_backed: false }))).toEqual(["lab_not_certificate_backed"])
    expect(flagsOf(product({ effects_ai_suggested: true }))).toEqual(["effects_ai_suggested"])
    expect(flagsOf(product({ lab_applicable: false, coa_backed: false, effects_ai_suggested: true }))).toEqual([])
  })

  it("counts every status but checks and lists published products only", () => {
    const report = evaluateCatalogHealth([
      product({ id: "a", handle: "a" }),
      product({ id: "b", handle: "b", status: "draft", thumbnail: null }),
      product({ id: "c", handle: "c", status: "rejected" }),
      product({ id: "d", handle: "d", status: "archived" }),
      product({ id: "e", handle: "e", thumbnail: null }),
    ])
    expect(report.counts).toEqual({ published: 2, draft: 1, proposed: 0, rejected: 1, other: 1, total: 5 })
    expect(report.published_checked).toBe(2)
    expect(report.items.map((i) => i.product_id)).toEqual(["e"])
  })

  it("summary counts each flag once per product and lists the most flagged first", () => {
    const report = evaluateCatalogHealth([
      product({ id: "a", title: "A", thumbnail: null }),
      product({ id: "b", title: "B", thumbnail: null, brand: null, coa_backed: false }),
    ])
    expect(Object.keys(report.summary)).toEqual([...HEALTH_FLAGS])
    expect(report.summary).toMatchObject({ no_thumbnail: 2, no_brand: 1, lab_not_certificate_backed: 1, size_no_stock: 0 })
    expect(report.items.map((i) => i.product_id)).toEqual(["b", "a"])
  })
})

describe("stockByVariant", () => {
  const variant = (over: Partial<IndexVariant> = {}): IndexVariant => ({
    variant_id: "v1",
    variant_sku: null,
    variant_title: "1/8",
    denomination: null,
    required_quantity: 1,
    product_id: "p1",
    product_handle: "p1",
    product_title: "P",
    product_status: "published",
    manage_inventory: true,
    ...over,
  })
  const item = (id: string, stocked: number | null, reserved: number, variants: IndexVariant[]): IndexItem => ({
    inventory_item_id: id,
    sku: id,
    title: id,
    stocked,
    reserved,
    variants,
  })
  const index = (items: IndexItem[]): CatalogIndex => ({ items })

  it("ok with stock, none when nothing is available, no_level when the warehouse has no level", () => {
    const map = stockByVariant(
      index([
        item("a", 5, 0, [variant({ variant_id: "ok" })]),
        item("b", 3, 3, [variant({ variant_id: "none" })]),
        item("c", null, 0, [variant({ variant_id: "nolevel" })]),
        item("d", 5, 0, [variant({ variant_id: "unmanaged", manage_inventory: false })]),
      ])
    )
    expect(Object.fromEntries(map)).toEqual({ ok: "ok", none: "none", nolevel: "no_level", unmanaged: "not_managed" })
  })

  it("a size of a shared pool needs enough of the pool for one unit of that size", () => {
    const map = stockByVariant(
      index([item("pool", 3, 0, [variant({ variant_id: "small", required_quantity: 1 }), variant({ variant_id: "big", required_quantity: 7 })])])
    )
    expect(map.get("small")).toBe("ok")
    expect(map.get("big")).toBe("short")
  })

  it("keeps the worst state when a variant is fed by several items", () => {
    const map = stockByVariant(index([item("a", 5, 0, [variant()]), item("b", null, 0, [variant()])]))
    expect(map.get("v1")).toBe("no_level")
  })
})

describe("audit gaps: pool-short sizes, sales channel, description and draft readiness", () => {
  it("a size the shared pool cannot cover is size_pool_short, not size_no_stock", () => {
    const item = (stocked: number): CatalogIndex["items"][number] => ({
      inventory_item_id: "ii", sku: "pool", title: "pool", stock_unit: "half_gram", stocked, reserved: 0,
      variants: [
        { variant_id: "eighth", variant_sku: null, variant_title: "1/8", denomination: "0.125", required_quantity: 7, product_id: "p", product_handle: "p", product_title: "P", product_status: "published" },
        { variant_id: "oz", variant_sku: null, variant_title: "1 oz", denomination: "1", required_quantity: 56, product_id: "p", product_handle: "p", product_title: "P", product_status: "published" },
      ],
    })
    const stock = stockByVariant({ items: [item(40)] })
    expect(stock.get("eighth")).toBe("ok")
    expect(stock.get("oz")).toBe("short")
    expect(stockByVariant({ items: [item(0)] }).get("oz")).toBe("none")
    const report = evaluateCatalogHealth([product({ variants: [{ id: "eighth", title: "1/8", usd_price: 30, stock: "ok" }, { id: "oz", title: "1 oz", usd_price: 200, stock: "short" }] })])
    expect(report.items[0].flags).toEqual(["size_pool_short"])
    expect(report.summary.size_pool_short).toBe(1)
    expect(report.summary.size_no_stock).toBe(0)
    expect(report.items[0].sizes).toEqual([{ variant_id: "oz", title: "1 oz", flags: ["size_pool_short"] }])
  })

  it("flags a published product outside the sales channel, and one with no description; an unknown channel never flags", () => {
    expect(flagsOf(product({ in_sales_channel: false }))).toEqual(["not_in_sales_channel"])
    expect(flagsOf(product({ has_description: false }))).toEqual(["no_description"])
    expect(flagsOf(product({ in_sales_channel: null }))).toEqual([])
  })

  it("the draft view judges drafts with the same flags and leaves published products out", () => {
    const draft = product({ id: "d", handle: "d", status: "draft", thumbnail: null, in_sales_channel: false })
    const live = product({ id: "l", handle: "l", thumbnail: null })
    const report = evaluateCatalogHealth([draft, live], { status: "draft" })
    expect(report.status).toBe("draft")
    expect(report.checked).toBe(1)
    expect(report.items.map((i) => i.product_id)).toEqual(["d"])
    expect(report.items[0].flags).toEqual(["no_thumbnail", "not_in_sales_channel"])
    expect(report.published_with_issues).toBeNull()
    expect(report.published_checked).toBe(1)
    const published = evaluateCatalogHealth([draft, live])
    expect(published.status).toBe("published")
    expect(published.items.map((i) => i.product_id)).toEqual(["l"])
    expect(published.published_with_issues).toBe(1)
  })
})
