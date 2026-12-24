const availability = jest.fn(async (_query: unknown, input: { variant_ids: string[] }) =>
  Object.fromEntries(input.variant_ids.map((id) => [id, { availability: id === "v1a" ? 4 : 0 }]))
)
jest.mock("../../../lib/catalog-summary/availability", () => ({
  getWholeLineAvailability: (query: unknown, input: { variant_ids: string[] }) => availability(query, input),
}))
// Execute the actual read-only step without booting the workflow engine or a database.
jest.mock("@medusajs/framework/workflows-sdk", () => ({
  createStep: (_name: string, handler: unknown) => handler,
  createWorkflow: () => ({}),
  StepResponse: class {
    constructor(public result: unknown) {}
  },
  WorkflowResponse: class {},
}))
import { CARD_READS, readCatalogCardsStep } from "../index"

// Review speed-catalog-pages finding 7: the step that decides what a listing shows, run against a small fake catalog
// whose query.graph applies the filters the way the module query does (status, ids, the category rule, the price
// context). Soft-deleted rows are excluded by query.graph itself (no `withDeleted` is ever passed: asserted below).
type Variant = {
  id: string; title: string; manage_inventory: boolean; allow_backorder: boolean; price?: number; original?: number
  metadata?: Record<string, unknown> | null
}
type Product = {
  id: string; handle: string; status: "published" | "draft"; channels: string[]; categories: string[]
  metadata?: Record<string, unknown>; strain?: Record<string, unknown> | null; variants: Variant[]
}
const CATEGORIES: Record<string, { id: string; handle: string; name: string; is_active: boolean; is_internal: boolean }> = {
  pcat_flower: { id: "pcat_flower", handle: "flower", name: "Flower", is_active: true, is_internal: false },
  pcat_vapes: { id: "pcat_vapes", handle: "vapes", name: "Vapes", is_active: true, is_internal: false },
  pcat_hidden: { id: "pcat_hidden", handle: "hidden", name: "Hidden", is_active: true, is_internal: true },
  pcat_off: { id: "pcat_off", handle: "off", name: "Off", is_active: false, is_internal: false },
}
const PRODUCTS: Product[] = [
  {
    id: "prod_1", handle: "one", status: "published", channels: ["sc_a"], categories: ["pcat_flower", "pcat_vapes"],
    metadata: { unit: "g", legacy_id: "secret", low_stock_threshold: 5 },
    strain: { strain_type: "hybrid", thc_percentage: 22, lab_certified: false, updated_by: "staff", data_source: "manual" },
    variants: [
      {
        id: "v1a", title: "1/8", manage_inventory: true, allow_backorder: false, price: 30, original: 40,
        metadata: { denomination: 0.125, popular: false, low_stock_threshold: 3, sale_price: 25, legacy_id: "secret" },
      },
      { id: "v1b", title: "1 oz", manage_inventory: false, allow_backorder: true, price: 200, original: 200, metadata: { denomination: 1, popular: true } },
    ],
  },
  { id: "prod_2", handle: "draft", status: "draft", channels: ["sc_a"], categories: ["pcat_flower"], variants: [] },
  { id: "prod_3", handle: "other-channel", status: "published", channels: ["sc_b"], categories: ["pcat_flower"], variants: [] },
  { id: "prod_4", handle: "no-sizes", status: "published", channels: ["sc_a"], categories: ["pcat_flower"], variants: [] },
  {
    id: "prod_5", handle: "unpriced", status: "published", channels: ["sc_a"], categories: ["pcat_flower", "pcat_hidden", "pcat_off"],
    variants: [{ id: "v5", title: "1 unit", manage_inventory: true, allow_backorder: true }],
  },
  { id: "prod_6", handle: "vape", status: "published", channels: ["sc_a", "sc_b"], categories: ["pcat_vapes"], variants: [] },
]

const pickFields = (p: Product, fields: string[], categoryRule: { id: string[] } | undefined, priced: boolean) => {
  const row: Record<string, unknown> = {}
  for (const f of fields) {
    if (!f.includes(".")) row[f] = (p as unknown as Record<string, unknown>)[f] ?? (f === "title" ? p.handle.toUpperCase() : null)
  }
  if (fields.some((f) => f.startsWith("categories."))) {
    row.categories = p.categories.filter((c) => !categoryRule || categoryRule.id.includes(c)).map((c) => CATEGORIES[c])
  }
  if (fields.some((f) => f.startsWith("strain_profile"))) row.strain_profile = p.strain ?? null
  if (fields.some((f) => f.startsWith("variants."))) {
    row.variants = p.variants.map((v) => ({
      id: v.id, title: v.title, manage_inventory: v.manage_inventory, allow_backorder: v.allow_backorder,
      calculated_price: priced && v.price !== undefined ? { calculated_amount: v.price, original_amount: v.original } : null,
      ...(fields.includes("variants.metadata") ? { metadata: v.metadata ?? null } : {}),
    }))
  }
  return row
}

let ghost = false
const graph = jest.fn(async (args: Record<string, any>) => {
  expect(args.withDeleted).toBeUndefined()
  if (args.entity === "region") return { data: [{ id: "reg_us", currency_code: "usd" }] }
  if (args.entity === "product_sales_channel") {
    const rows = PRODUCTS.flatMap((p) => (p.channels.includes(args.filters.sales_channel_id[0]) ? [{ product_id: p.id }] : []))
      .sort((a, b) => a.product_id.localeCompare(b.product_id))
    return { data: rows.slice(args.pagination.skip, args.pagination.skip + args.pagination.take) }
  }
  if (args.entity === "product_category") {
    const { id, is_internal, is_active } = args.filters
    const cats = Object.values(CATEGORIES).filter((c) => id.includes(c.id) && c.is_internal === is_internal && c.is_active === is_active)
    return { data: cats.map((c) => ({ id: c.id, products: PRODUCTS.filter((p) => p.categories.includes(c.id)).map((p) => ({ id: p.id })) })) }
  }
  if (args.entity === "product") {
    const ctx = args.context?.variants?.calculated_price
    const priced = Boolean(ctx && ctx.region_id === "reg_us" && ctx.currency_code === "usd")
    let rows = PRODUCTS.filter((p) => p.status === args.filters.status && args.filters.id.includes(p.id))
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((p) => pickFields(p, args.fields, args.filters.categories, priced))
    // A product published between two of the parallel reads appears only in the variant read: it must be dropped.
    if (ghost && args.fields.includes("variants.id")) rows = [...rows, { id: "prod_ghost", variants: [] }]
    return { data: rows }
  }
  throw new Error(`unexpected entity ${args.entity}`)
})

const run = async (input: Record<string, unknown>) =>
  ((await (readCatalogCardsStep as unknown as Function)(
    { region_id: "reg_us", sales_channel_id: "sc_a", ...input },
    { container: { resolve: () => ({ graph }) } }
  )) as { result: { products: Array<Record<string, any>>; count: number; offset: number } }).result

beforeEach(() => {
  ghost = false
  graph.mockClear()
  availability.mockClear()
})

it("lists only published products of the key's channel, merged from the four lean reads", async () => {
  ghost = true
  const { products, count } = await run({})
  expect(products.map((p) => p.id)).toEqual(["prod_1", "prod_4", "prod_5", "prod_6"])
  expect(count).toBe(4)
  // Products with no sizes are kept (the card shows them sold out), ghosts of the other reads are not.
  expect(products.find((p) => p.id === "prod_4")?.variants).toEqual([])
  const productReads = graph.mock.calls.map(([a]) => a).filter((a) => a.entity === "product" && a.fields.length > 1)
  expect(productReads.map((a) => a.fields).sort()).toEqual(Object.values(CARD_READS).sort())
  expect(productReads.every((a) => a.filters.status === "published")).toBe(true)
})

it("prices for the region and its currency only, keeps stock and backorder flags, and asks stock for managed sizes only", async () => {
  const { products } = await run({})
  const one = products.find((p) => p.id === "prod_1")!
  expect(one.variants).toEqual([
    {
      id: "v1a", title: "1/8", manage_inventory: true, allow_backorder: false, inventory_quantity: 4,
      calculated_price: { calculated_amount: 30, original_amount: 40 }, metadata: { denomination: 0.125, popular: false },
    },
    {
      id: "v1b", title: "1 oz", manage_inventory: false, allow_backorder: true, inventory_quantity: null,
      calculated_price: { calculated_amount: 200, original_amount: 200 }, metadata: { denomination: 1, popular: true },
    },
  ])
  // A size Medusa returned no price for stays unpriced (the storefront never counts it as buyable).
  expect(products.find((p) => p.id === "prod_5")!.variants[0].calculated_price).toBeNull()
  expect(availability.mock.calls.flatMap(([, input]) => input.variant_ids).sort()).toEqual(["v1a", "v5"])
  const variantRead = graph.mock.calls.map(([a]) => a).find((a) => a.fields?.includes("variants.id"))
  expect(variantRead!.context.variants.calculated_price).toMatchObject({ region_id: "reg_us", currency_code: "usd" })
})

it("sends only allow-listed metadata and the public strain fields", async () => {
  const one = (await run({})).products.find((p) => p.id === "prod_1")!
  expect(one.metadata).toEqual({ unit: "g" })
  // Variant metadata: exactly the two public keys a card reads, never a staff key (low_stock_threshold, sale_price ...).
  for (const v of one.variants) {
    expect(Object.keys(v.metadata).every((k) => ["denomination", "popular"].includes(k))).toBe(true)
    expect(v.metadata).not.toHaveProperty("low_stock_threshold")
    expect(v.metadata).not.toHaveProperty("sale_price")
  }
  // A size with no metadata sends an empty object, never null or another entity's keys.
  expect((await run({})).products.find((p) => p.id === "prod_5")!.variants[0].metadata).toEqual({})
  expect(one.strain_profile).not.toHaveProperty("updated_by")
  expect(one.strain_profile).not.toHaveProperty("data_source")
  expect(one.strain_profile?.thc_percentage ?? null).toBeNull() // not certified: no lab numbers
})

it("applies the store route's category rule and returns the product's whole categories relation, as the store route does", async () => {
  const flower = await run({ category_id: "pcat_flower" })
  expect(flower.products.map((p) => p.id)).toEqual(["prod_1", "prod_4", "prod_5"])
  // Review speed-catalog-pages-fix1 finding 4: the real modules (integration-tests/http/catalog-cards.spec.ts) return
  // the whole relation for a category listing, and so does GET /store/products.
  expect(flower.products.find((p) => p.id === "prod_1")!.categories.map((c) => c.id)).toEqual(["pcat_flower", "pcat_vapes"])
  expect((await run({ category_id: "pcat_hidden" })).products).toEqual([])
  expect((await run({ category_id: "pcat_off" })).products).toEqual([])
  expect((await run({ category_id: "pcat_hidden" })).count).toBe(0)
})

it("pages by sorted id: pages never overlap, together they are the listing, and count is the listing's size", async () => {
  const first = await run({ offset: 0, limit: 3 })
  const second = await run({ offset: 3, limit: 3 })
  const past = await run({ offset: 4, limit: 3 })
  expect(first.products.map((p) => p.id)).toEqual(["prod_1", "prod_4", "prod_5"])
  expect(second.products.map((p) => p.id)).toEqual(["prod_6"])
  expect(past.products).toEqual([])
  expect([first.count, second.count, past.count]).toEqual([4, 4, 4])
  expect(second.offset).toBe(3)
})

it("refuses a region it cannot find", async () => {
  graph.mockImplementationOnce(async () => ({ data: [] }))
  await expect(run({ region_id: "reg_missing" })).rejects.toThrow("Region not found")
})
