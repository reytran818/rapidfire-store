import { summarizeCatalog, type SummaryProduct } from "../summary"

const now = Date.parse("2026-11-01")
const product = (
  n: number,
  extra: Partial<SummaryProduct> = {}
): SummaryProduct => ({
  id: `p${n}`,
  created_at: "2026-10-31",
  metadata: {},
  categories: [{ handle: "flower" }],
  strain_profile: {
    brands: ["alpha", "ALPHA", "beta"],
    effects: ["relaxed"],
    effects_source: "staff",
  },
  variants: [
    {
      id: `v${n}`,
      manage_inventory: true,
      calculated_price: { calculated_amount: 8, original_amount: 10 },
    },
  ],
  ...extra,
})
it("counts every product but returns only 16 in-stock ids per rail, including sales beyond the first page", () => {
  const products = Array.from({ length: 130 }, (_, n) => product(n))
  const stock = Object.fromEntries(
    products.map((p, n) => [p.variants![0].id, n === 0 ? 0 : 1])
  )
  const result = summarizeCatalog(products, stock, now, 30)
  expect(result.categories).toEqual([
    { handle: "flower", count: 130, available: 129 },
  ])
  expect(result.brands).toEqual([
    { slug: "alpha", count: 130, available: 129 },
    { slug: "beta", count: 130, available: 129 },
  ])
  // The sold-out product (n = 0) is discounted but cannot be bought, so it is not a purchasable sale.
  expect(result.rails.find((r) => r.key === "sale")).toMatchObject({
    count: 129,
    ids: products.slice(1, 17).map((p) => p.id),
  })
  expect(result.rails.find((r) => r.key === "new")?.count).toBe(129)
  expect(result.feelings).toEqual([{ value: "relaxed", count: 130, ai: false }])
  expect(JSON.stringify(result)).not.toMatch(
    /calculated_amount|metadata|original_amount|variants/
  )
})
it("counts every category, keeps real sale prices, published dates, untracked and backorder stock", () => {
  const products = [
    product(1, {
      created_at: "2020-01-01",
      metadata: { published_at: "2026-10-31" },
      categories: [{ handle: "vapes" }, { handle: "flower" }],
    }),
    product(2, {
      metadata: { sale_price: 1 },
      variants: [
        {
          id: "v2",
          manage_inventory: false,
          calculated_price: { calculated_amount: 10, original_amount: 10 },
        },
      ],
    }),
    product(3, {
      variants: [{ id: "v3", manage_inventory: true, allow_backorder: true, calculated_price: { calculated_amount: 10, original_amount: 10 } }],
    }),
    product(4, {
      created_at: "2020-01-01",
      strain_profile: {
        brands: ["bad slug"],
        effects: ["invented", "happy"],
        effects_source: "ai_suggested",
      },
    }),
  ]
  const result = summarizeCatalog(products, { v1: 1 }, now, 30)
  expect(result.categories).toEqual([
    { handle: "vapes", count: 1, available: 1 },
    { handle: "flower", count: 4, available: 3 },
  ])
  // p4 is discounted but sold out, so only p1 is a purchasable sale.
  expect(result.rails.find((r) => r.key === "sale")?.count).toBe(1)
  expect(result.rails.find((r) => r.key === "new")?.count).toBe(3)
  expect(result.feelings.find((f) => f.value === "happy")).toEqual({
    value: "happy",
    count: 1,
    ai: true,
  })
})

it("orders graph Date objects exactly like the JSON dates used by storefront tiles", () => {
  const old = product(1, { created_at: new Date("2026-11-01T00:00:00Z") })
  const recent = product(2, { created_at: new Date("2026-11-02T00:00:00Z") })
  const result = summarizeCatalog([old, recent], { v1: 1, v2: 1 }, now, 30)
  expect(result.rails.find((r) => r.key === "category:flower")?.ids).toEqual([
    "p2",
    "p1",
  ])
})

const mk = (id: string, variants: SummaryProduct["variants"], categories = [{ handle: "flower" }]): SummaryProduct => ({
  id, created_at: "2026-10-31", metadata: {}, categories, strain_profile: null, variants,
})
const sale = { calculated_amount: 8, original_amount: 10 }
const full = { calculated_amount: 10, original_amount: 10 }

it("a published product with no sizes is unavailable and fills no rail ids", () => {
  const result = summarizeCatalog([mk("none", []), mk("nul", null), mk("ok", [{ id: "v", manage_inventory: true, calculated_price: full }])], { v: 2 }, now, 30)
  expect(result.categories).toEqual([{ handle: "flower", count: 3, available: 1 }])
  expect(result.rails.find((r) => r.key === "category:flower")).toEqual({ key: "category:flower", count: 3, ids: ["ok"] })
  expect(result.rails.find((r) => r.key === "new")).toEqual({ key: "new", count: 1, ids: ["ok"] })
})

it("a product in two categories counts once in each, with its id on both category rails", () => {
  const p = mk("two", [{ id: "v", manage_inventory: true, calculated_price: full }], [{ handle: "flower" }, { handle: "vapes" }, { handle: "flower" }])
  const result = summarizeCatalog([p], { v: 1 }, now, 30)
  expect(result.categories).toEqual([
    { handle: "flower", count: 1, available: 1 },
    { handle: "vapes", count: 1, available: 1 },
  ])
  expect(result.rails.filter((r) => r.key.startsWith("category:")).map((r) => [r.key, r.ids])).toEqual([
    ["category:flower", ["two"]],
    ["category:vapes", ["two"]],
  ])
})

it("the sale rail needs a discounted size that can be bought", () => {
  const soldOutSale = mk("a", [
    { id: "a1", manage_inventory: true, calculated_price: sale },
    { id: "a2", manage_inventory: true, calculated_price: { calculated_amount: 10, original_amount: 10 } },
  ])
  const inStockSale = mk("b", [
    { id: "b1", manage_inventory: true, calculated_price: sale },
    { id: "b2", manage_inventory: true, calculated_price: { calculated_amount: 10, original_amount: 10 } },
  ])
  const result = summarizeCatalog([soldOutSale, inStockSale], { a1: 0, a2: 5, b1: 3, b2: 0 }, now, 30)
  // "a" is in stock overall (its full-price size) but its discounted size is sold out.
  expect(result.categories[0]).toEqual({ handle: "flower", count: 2, available: 2 })
  expect(result.rails.find((r) => r.key === "sale")).toEqual({ key: "sale", count: 1, ids: ["b"] })
})

it("a size with no calculated price never makes a product available or New (audit 8, finding 1)", () => {
  const unpriced = mk("unpriced", [
    { id: "u1", manage_inventory: true },
    { id: "u2", manage_inventory: false, calculated_price: null },
    { id: "u3", manage_inventory: true, allow_backorder: true, calculated_price: { calculated_amount: null, original_amount: 10 } },
  ])
  const priced = mk("priced", [{ id: "p1", manage_inventory: true, calculated_price: full }])
  const result = summarizeCatalog([unpriced, priced], { u1: 5, p1: 1 }, now, 30)
  expect(result.categories).toEqual([{ handle: "flower", count: 2, available: 1 }])
  expect(result.rails.find((r) => r.key === "new")).toEqual({ key: "new", count: 1, ids: ["priced"] })
  expect(result.rails.find((r) => r.key === "category:flower")?.ids).toEqual(["priced"])
})
