import { buildChecklist, type ChecklistInput } from "../../ai/listing/checklist"
import { computeCompleteness } from "../../lab-data/completeness"
import { evaluateProductStock } from "../../inventory/low-stock/evaluate"
import type { CatalogIndex } from "../../inventory/restock/types"
import { evaluateCatalogHealth, type HealthProduct } from "../evaluate"
import { productRuleFacts, sizeIsStocked, stockByVariant, type VariantRaw } from "../rules"
import { serializeProduct } from "../../../api/admin/lab-data/helpers"
import { toProductRecord } from "../../../workflows/lab-data/load-products"

// Every surface (the publish checklist, the catalog health report, the Lab data page and the Low stock page) must give
// the same answer for the same product. Each fixture goes through the same loader-facing path the workflows use:
// toProductRecord -> productRuleFacts (one rule module) -> each surface.

const pool = (stocked: number | null): CatalogIndex["items"][number] => ({
  inventory_item_id: "ii_pool",
  sku: "pool",
  title: "pool",
  stock_unit: "half_gram",
  stocked,
  reserved: 0,
  variants: [
    { variant_id: "v_eighth", variant_sku: null, variant_title: "1/8", denomination: "0.125", required_quantity: 7, product_id: "p_flower", product_handle: "flower", product_title: "Flower", product_status: "published" },
    { variant_id: "v_quarter", variant_sku: null, variant_title: "1/4", denomination: "0.25", required_quantity: 14, product_id: "p_flower", product_handle: "flower", product_title: "Flower", product_status: "published" },
  ],
})

const price = (amount: number, price_list_id: string | null = null) => ({ amount, currency_code: "usd", price_list_id })

type Fixture = {
  name: string
  raw: Parameters<typeof toProductRecord>[0]
  variants: VariantRaw[]
  index: CatalogIndex
  expect: { stockDone: boolean; priceDone: boolean; labDone: boolean; labApplicable: boolean; flags: string[] }
}

const lab = { thc_percentage: 22, coa_url: "https://example.com/c.pdf", lab_tested_at: "2026-09-01", data_source: "coa_ai" }
const flowerCats = [{ id: "c_flower", name: "Flower", handle: "flower" }]
const twoSizes: VariantRaw[] = [
  { id: "v_eighth", title: "1/8", manage_inventory: true, prices: [price(30)] },
  { id: "v_quarter", title: "1/4", manage_inventory: true, prices: [price(55)] },
]
const index = (stocked: number | null): CatalogIndex => ({ items: [pool(stocked)] })

const fixtures: Fixture[] = [
  {
    name: "complete flower, pool stocked, certificate-backed",
    raw: { id: "p_flower", handle: "flower", title: "Flower", status: "published", categories: flowerCats, variants: [], strain_profile: { id: "sp1", ...lab } },
    variants: twoSizes,
    index: index(40),
    expect: { stockDone: true, priceDone: true, labDone: true, labApplicable: true, flags: [] },
  },
  {
    name: "pool with one half-gram: no size can be sold, but the pool is not empty (finding 1, 8)",
    raw: { id: "p_flower", handle: "flower", title: "Flower", status: "published", categories: flowerCats, variants: [], strain_profile: { id: "sp1", ...lab } },
    variants: twoSizes,
    index: index(1),
    expect: { stockDone: false, priceDone: true, labDone: true, labApplicable: true, flags: ["size_pool_short"] },
  },
  {
    name: "size whose only USD price is a sale list entry (finding 3)",
    raw: { id: "p_flower", handle: "flower", title: "Flower", status: "published", categories: flowerCats, variants: [], strain_profile: { id: "sp1", ...lab } },
    variants: [{ id: "v_eighth", title: "1/8", manage_inventory: true, prices: [price(30, "plist_sale")] }, twoSizes[1]],
    index: index(40),
    expect: { stockDone: true, priceDone: false, labDone: true, labApplicable: true, flags: ["size_missing_price"] },
  },
  {
    name: "link and test date with no potency numbers (finding 2)",
    raw: {
      id: "p_flower",
      handle: "flower",
      title: "Flower",
      status: "published",
      categories: flowerCats,
      variants: [],
      strain_profile: { id: "sp1", coa_url: "https://example.com/c.pdf", lab_tested_at: new Date("2026-09-01"), data_source: null },
    },
    variants: twoSizes,
    index: index(40),
    expect: { stockDone: true, priceDone: true, labDone: false, labApplicable: true, flags: ["lab_not_certificate_backed"] },
  },
  {
    name: "CBD product with only cbd_percentage and a certificate",
    raw: { id: "p_cbd", handle: "cbd", title: "CBD", status: "published", categories: flowerCats, variants: [], strain_profile: { id: "sp1", strain_type: "cbd", cbd_percentage: 14, coa_url: "https://example.com/c.pdf", lab_tested_at: "2026-09-01", data_source: "coa_ai" } },
    variants: twoSizes,
    index: index(40),
    expect: { stockDone: true, priceDone: true, labDone: true, labApplicable: true, flags: [] },
  },
  {
    name: "accessories category by name, no lab data, handle is not accessories (finding 6)",
    raw: { id: "p_acc", handle: "merch-things", title: "Grinder", status: "published", categories: [{ id: "c_acc", name: "Accessories", handle: "merch-things" }], variants: [], strain_profile: null },
    variants: [{ id: "v_acc", title: "1 unit", manage_inventory: true, prices: [price(20)] }],
    index: { items: [{ inventory_item_id: "ii_acc", sku: "acc", title: "acc", stocked: 5, reserved: 0, variants: [{ variant_id: "v_acc", variant_sku: null, variant_title: "1 unit", denomination: null, required_quantity: 1, product_id: "p_acc", product_handle: "merch-things", product_title: "Grinder", product_status: "published" }] }] },
    expect: { stockDone: true, priceDone: true, labDone: true, labApplicable: false, flags: [] },
  },
  {
    name: "published product with no sizes at all (finding 4)",
    raw: { id: "p_empty", handle: "empty", title: "Empty", status: "published", categories: flowerCats, variants: [], strain_profile: { id: "sp1", ...lab } },
    variants: [],
    index: index(40),
    expect: { stockDone: false, priceDone: false, labDone: true, labApplicable: true, flags: ["no_sizes"] },
  },
  {
    name: "size that does not manage inventory is nothing to enter",
    raw: { id: "p_flower", handle: "flower", title: "Flower", status: "published", categories: flowerCats, variants: [], strain_profile: { id: "sp1", ...lab } },
    variants: [{ id: "v_eighth", title: "1/8", manage_inventory: false, prices: [price(30)] }, twoSizes[1]],
    index: { items: [{ ...pool(40), variants: [{ ...pool(40).variants[0], manage_inventory: false }, pool(40).variants[1]] }] },
    expect: { stockDone: true, priceDone: true, labDone: true, labApplicable: true, flags: [] },
  },
]

describe.each(fixtures)("every surface agrees: $name", (fx) => {
  const loaded = toProductRecord(fx.raw, null)
  const stock = stockByVariant(fx.index)
  const facts = productRuleFacts({
    categories: loaded.categories,
    product_type: loaded.product_type,
    lab: { ...loaded.state, ...loaded.meta },
    appliedExtraction: false,
    variants: fx.variants,
    stock,
  })

  const checklistItems = buildChecklist({
    status: "draft",
    description: "A description.",
    thumbnail: "https://example.com/a.webp",
    images: [{ alt: "A jar" }],
    variants: facts.variants.map((v) => ({ title: v.title, usd_price: v.usd_price, stock: v.stock })),
    lab: { ...loaded.state, data_source: loaded.meta.data_source ?? null } as NonNullable<ChecklistInput["lab"]>,
    coa_applied: false,
    brand: "acme",
    category_count: loaded.categories.length,
    in_sales_channel: true,
    warnings: { count: 0, reviewed: false },
    lab_applicable: facts.lab_applicable,
  })
  const step = (key: string) => checklistItems.find((i) => i.key === key)!.done

  const health = evaluateCatalogHealth([
    {
      id: loaded.id,
      handle: loaded.handle,
      title: loaded.title,
      status: "published",
      thumbnail: "https://example.com/a.webp",
      images: [{ url: "https://example.com/a.webp", alt: "A jar" }],
      brand: "acme",
      category_count: loaded.categories.length,
      variants: facts.variants,
      lab_applicable: facts.lab_applicable,
      coa_backed: facts.coa_backed,
      effects_ai_suggested: false,
      has_description: true,
      in_sales_channel: true,
    } satisfies HealthProduct,
  ])
  const flags = health.items[0]?.flags ?? []
  const serialized = serializeProduct(loaded)

  it("the publish checklist gives the expected answer", () => {
    expect(step("stock")).toBe(fx.expect.stockDone)
    expect(step("prices")).toBe(fx.expect.priceDone)
    expect(step("lab_data")).toBe(fx.expect.labDone || !fx.expect.labApplicable)
  })

  it("the catalog health report flags exactly what the checklist leaves open", () => {
    expect(flags).toEqual(expect.arrayContaining(fx.expect.flags))
    expect(flags.includes("no_sizes")).toBe(fx.variants.length === 0)
    if (fx.variants.length === 0) return // no sizes: the no_sizes flag stands in for the size flags
    const sizeStockFlagged = flags.includes("size_no_stock") || flags.includes("size_no_stock_level") || flags.includes("size_pool_short")
    expect(!sizeStockFlagged).toBe(fx.expect.stockDone)
    expect(flags.includes("size_missing_price")).toBe(!fx.expect.priceDone)
    expect(flags.includes("lab_not_certificate_backed")).toBe(fx.expect.labApplicable && !fx.expect.labDone)
  })

  it("the Lab data page agrees on certificate backing and applicability", () => {
    expect(serialized.coa_backed).toBe(fx.expect.labApplicable ? fx.expect.labDone : false)
    expect(serialized.completeness.applicable).toBe(fx.expect.labApplicable)
    expect(serialized.completeness.checks.coa).toBe(serialized.coa_backed)
    expect(computeCompleteness({ ...loaded.state, ...loaded.meta }, facts.kind, { coaBacked: facts.coa_backed }).checks.coa).toBe(facts.coa_backed)
  })

  it("the Low stock page counts a size as stocked exactly when the checklist does", () => {
    if (fx.variants.length === 0) return
    const rows = evaluateProductStock(fx.index, loaded.id)
    for (const size of facts.variants) {
      const row = rows.flatMap((r) => r.sizes).find((s) => s.variant_id === size.id)
      if (!row || size.stock === "not_managed") continue // Low stock claims no count for an untracked size
      expect(sizeIsStocked(size.stock)).toBe((row.purchasable_units ?? 0) > 0)
    }
  })
})

describe("the photo question has one answer", () => {
  const base = { status: "draft", description: "A description.", coa_applied: false, variants: [], lab: null, warnings: { count: 0, reviewed: false }, lab_applicable: false } as unknown as ChecklistInput
  it("a thumbnail with an alt-less image is not done in the checklist and is flagged in the health report", () => {
    const images = [{ alt: "A jar" }, { alt: null }]
    const thumbnail = "https://example.com/a.webp"
    const done = buildChecklist({ ...base, thumbnail, images }).find((i) => i.key === "photo")!.done
    const report = evaluateCatalogHealth([
      { id: "p", handle: "p", title: "P", status: "published", thumbnail, images: images.map((i, n) => ({ url: `https://example.com/${n}.webp`, alt: i.alt })), brand: "acme", category_count: 1, variants: [], lab_applicable: false, coa_backed: false, effects_ai_suggested: false, has_description: true, in_sales_channel: true } satisfies HealthProduct,
    ])
    expect(done).toBe(false)
    expect(report.items[0].flags).toContain("image_missing_alt")
  })
})
