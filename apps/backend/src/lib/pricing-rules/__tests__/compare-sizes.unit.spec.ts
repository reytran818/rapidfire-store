import { attachSizeComparisons } from "../size-comparison-read"
import { compareSizes, comparisonSettings } from "../compare-sizes"
import { matchRoute, requiredPermissions } from "../../staff/route-policy"

const size = (id: string, denomination: number, amount: number, stock = 2) => ({
  id, product_id: "p", metadata: { denomination }, title: denomination + "oz",
  manage_inventory: true, allow_backorder: false, inventory_quantity: stock,
  calculated_price: { currency_code: "usd", calculated_amount: amount, original_amount: 120, is_calculated_price_tax_inclusive: false },
})
const small = size("a", 0.125, 36)
const big = size("b", 0.25, 68)
const settings = { enabled: true, minimum_cents: 400 }
const product = { id: "p", metadata: { unit: "oz" }, variants: [small, big] }

it("uses current prices, exact contents and the nearest qualifying size at the inclusive threshold", () => {
  expect(compareSizes({ ...product, variants: [size("c", 0.5, 135), big, small] }, settings))
    .toEqual({ a: "7 g is $68: $32 more than 3.5 g, $4 less than two 3.5 g packs" })
  expect(compareSizes(product, { ...settings, minimum_cents: 401 })).toEqual({})
  expect(compareSizes(product, { ...settings, enabled: false })).toEqual({})
})

it("rounds only the displayed rate, including a half cent", () => {
  const variants = [size("a", 1, 10.12), size("b", 2, 20.23)].map(v => ({ ...v, title: v.metadata.denomination + "g" }))
  expect(compareSizes({ ...product, metadata: { unit: "g" }, variants }, { enabled: true, minimum_cents: 1 }))
    .toEqual({ a: "2 g is $20.23: $10.11 more than 1 g, $0.01 less than two 1 g packs" })
})

it("says whole ounces in the chips' own words", () => {
  const variants = [size("a", 1, 90), size("b", 2, 165)]
  expect(compareSizes({ ...product, variants }, settings)).toEqual({ a: "2 oz is $165: $75 more than 1 oz, $15 less than two 1 oz packs" })
  const three = [size("a", 1, 90, 5), size("b", 3, 240)]
  expect(compareSizes({ ...product, variants: three }, settings)).toEqual({ a: "3 oz is $240: $150 more than 1 oz, $30 less than three 1 oz packs" })
  const grams = [size("a", 0.5, 50), size("b", 1, 90)]
  expect(compareSizes({ ...product, variants: grams }, settings)).toEqual({ a: "1 oz is $90: $40 more than 14 g, $10 less than two 14 g packs" })
})

it.each([
  { inventory_quantity: 0 }, { inventory_quantity: null }, { allow_backorder: true }, { manage_inventory: false },
  { product_id: "another" }, { title: "2 units" }, { metadata: {} }, { metadata: { denomination: 0.24 } },
  { calculated_price: null }, ...[0, 35, 72, 80, 60.001, NaN].map(calculated_amount => ({
    calculated_price: { ...big.calculated_price, calculated_amount },
  })),
  { calculated_price: { ...big.calculated_price, currency_code: "eur" } },
  { calculated_price: { ...big.calculated_price, is_calculated_price_tax_inclusive: true } },
])("omits an unproven or unhelpful comparison %j", patch => {
  expect(compareSizes({ ...product, variants: [small, { ...big, ...patch }] }, settings)).toEqual({})
})

it("requires enough small packs, weight metadata and a single format", () => {
  expect(compareSizes({ ...product, variants: [{ ...small, inventory_quantity: 1 }, big] }, settings)).toEqual({})
  for (const metadata of [{ unit: "unit" }, {}, { unit: "oz", pack_size: 3 }]) {
    expect(compareSizes({ ...product, metadata }, settings)).toEqual({})
  }
})

it("bounds the display preference and uses the audited deals permission", () => {
  for (const minimum_cents of [0, 1.2, 100001, "1"]) {
    expect(comparisonSettings.safeParse({ enabled: true, minimum_cents }).success).toBe(false)
  }
  const match = matchRoute("POST", "/admin/deals-fees/compare-sizes")
  expect(requiredPermissions(match, {})).toContain("deals.edit")
  expect(match).toMatchObject({ policy: { action: "deals.changed" } })
})


it("suppresses quantity tiers, incomplete price reads and unavailable settings", async () => {
  const read = async (prices: unknown[]) => {
    const graph = jest.fn(async () => ({ data: ["a", "b"].map(id => ({ id, price_set: { prices } })) }))
    const scope = { resolve: () => ({ graph, getSizeComparison: async () => settings }) }
    const row = { ...product }
    await attachSizeComparisons(scope as never, row)
    return row
  }
  expect(await read([{ min_quantity: null, max_quantity: null }])).toHaveProperty("size_comparisons.a")
  for (const prices of [[], [{ min_quantity: 2 }], [{ max_quantity: 3 }]]) {
    expect(await read(prices)).not.toHaveProperty("size_comparisons")
  }
  await expect(attachSizeComparisons({} as never, product)).resolves.toBeUndefined()
})


it("separates the pack count from the weight", () => {
  const variants = [size("a", 1, 22, 3), size("b", 3, 50)].map(v => ({ ...v, title: v.metadata.denomination + "g" }))
  expect(compareSizes({ ...product, metadata: { unit: "g" }, variants }, settings).a).toContain("three 1 g")
})

it("never compares sizes that are not an exact multiple, however cheap the larger one is", () => {
  const variants = [size("a", 1, 22, 9), size("b", 3, 40, 9), size("c", 7, 90, 9)].map(v => ({ ...v, title: v.metadata.denomination + "g" }))
  const lines = compareSizes({ ...product, metadata: { unit: "g" }, variants }, { enabled: true, minimum_cents: 1 })
  expect(lines.a).toContain("3 g is") // 1 g to 3 g is exact; 7 g is never used as a "bigger" size for a 3 g pick
  expect(lines.b).toBeUndefined()
  expect(JSON.stringify(lines)).not.toMatch(/7 g is/)
})
