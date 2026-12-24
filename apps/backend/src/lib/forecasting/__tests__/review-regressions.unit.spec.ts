import { GET as productForecast } from "../../../api/admin/forecasting/products/[product_id]/route"
import { loadLatest } from "../../../api/admin/forecasting/helpers"

jest.mock("../../../api/admin/forecasting/helpers", () => ({ loadLatest: jest.fn(), runView: () => ({}) }))

import { buildForecast } from "../build"
import { buildBriefFacts, renderDeterministicBrief } from "../brief"
import { buyingListCsv } from "../csv"
import { formatQuantityTotals, totalQuantities } from "../quantities"
import { cart, historyStarter, input, inventory, NOW, order, poolProduct, settings } from "./fixtures"

function pool(id: string, titles: string[]) {
  const p = poolProduct(id, { metadata: { reorder_pack_size: 4 } })
  p.variants!.forEach((v, i) => { v.title = titles[i] })
  return p
}

function mixedPools(converted = false) {
  const products = [
    pool("pack", ["1 unit", "2 units", "4 units"]),
    pool("pack-two", ["2 units", "4 units", "8 units"]),
    pool("eighth", ["3.5g", "7g", "14g"]),
    pool("gram", ["1g", "2g", "4g"]),
    pool("unknown-a", ["Small", "Medium", "Large"]),
    pool("unknown-b", ["Small", "Medium", "Large"]),
  ]
  if (converted) products[2].variants!.forEach((v) => { v.inventory_items![0].required_quantity! *= 7 })
  return buildForecast(input({
    products,
    inventory: products.map((p) => ({ ...inventory(`${p.id}_pool`, 0),
      metadata: converted && p.id === "eighth" ? { stock_unit: "half_gram", stock_conversion_factor: 7 } : {},
    })),
    orders: [historyStarter(), order(products.map((p) => ({ product: p.id, variant: `${p.id}_s1`, qty: p.id === "eighth" ? 10 : 2 })), { daysAgo: 5 })],
    carts: [cart("abandoned", products.map((p) => ({ variant: `${p.id}_s1`, qty: p.id === "eighth" ? 10 : 2 })), 48)],
  }))
}

it.each(["dashboard", "brief", "CSV"])("preserves compatible %s totals across pool conversion", (surface) => {
  for (const converted of [false, true]) {
    const { summary, items } = mixedPools(converted)
    const expected = { units: 6, g: 37, "pool units (unknown-a_pool)": 2, "pool units (unknown-b_pool)": 2 }
    if (surface === "dashboard") {
      expect(summary.quantity_totals!.abandoned).toEqual(expected)
      expect(summary.quantity_totals!.sold).toEqual(expected)
      expect(summary.history.units).toBeNull()
      expect(summary.quantity_totals!.suggested).toEqual(totalQuantities(items, (i) => i.suggested_qty))
      expect(items.every((i) => i.quantity_compatibility)).toBe(true)
      expect(summary.suggested_units).toBeNull()
      expect(summary.lost_demand.abandoned_cart_units).toBeNull()
      expect(summary.brands[0].suggested_units).toBeNull()
      expect(summary.brands[0].quantities).toEqual(summary.quantity_totals!.suggested)
    }
    const reorder = items.map((i) => ({ ...i, needs_reorder: true, suggested_qty: i.abandoned_cart_units }))
    if (surface === "brief") {
      const facts = buildBriefFacts(summary, reorder, NOW)
      expect(facts.reorder_now.quantities).toEqual(expected)
      expect(facts.lost_demand.quantities).toEqual(expected)
      expect(facts.by_supplier[0].quantities).toEqual(expected)
      expect(renderDeterministicBrief(facts)).toContain(formatQuantityTotals(expected))
    }
    if (surface === "CSV") {
      const totals = buyingListCsv(reorder.map((item) => ({ item, quantity: item.suggested_qty })))
        .split("\r\n").filter((row) => row.includes('"Total for '))
      expect(totals).toHaveLength(4)
      for (const [unit, amount] of Object.entries(expected)) expect(totals).toContainEqual(expect.stringContaining(`"${unit}","${amount}"`))
    }
  }
})

it("isolates older stored pools whose physical compatibility is unavailable", () => {
  const items = mixedPools().items.map((item) => ({ ...item, quantity_compatibility: undefined }))
  const totals = totalQuantities(items, () => 1)
  expect(Object.keys(totals)).toHaveLength(6)
  expect(totals).not.toHaveProperty("pool units")
})

it.each(["brand", "product"] as const)("validates explicit %s supplier units against legacy weight before and after conversion", (source) => {
  for (const converted of [false, true]) {
    for (const [unit, expectedGrams] of [["units", source === "brand" ? 14 : null], ["g", 28]] as const) {
      const p = pool("weight", ["3.5g", "7g", "14g"])
      if (source === "product") p.metadata = { ...p.metadata, reorder_pack_size: unit === "g" ? 28 : 8, reorder_pack_size_unit: unit }
      if (converted) p.variants!.forEach((v) => { v.inventory_items![0].required_quantity! *= 7 })
      const result = buildForecast(input({ products: [p], inventory: [{ ...inventory("weight_pool", 0),
        metadata: converted ? { stock_unit: "half_gram", stock_conversion_factor: 7 } : {},
      }], settings: settings({ brands: source === "brand" ? { acme: { pack_size: unit === "g" ? 28 : 8, pack_size_unit: unit } } : {} }) }))
      const pack = result.items[0].pack_size
      expect(pack === null ? null : pack * (converted ? 1 : 3.5)).toBe(expectedGrams)
    }
  }
})

it.each(["brand", "product"] as const)("drops a 5 g %s pack that is not a whole number of legacy units, before and after conversion", (source) => {
  const packs: number[] = []
  for (const converted of [false, true]) {
    const p = pool("weight", ["3.5g", "7g", "14g"])
    if (source === "product") p.metadata = { ...p.metadata, reorder_pack_size: 5, reorder_pack_size_unit: "g" }
    if (converted) p.variants!.forEach((v) => { v.inventory_items![0].required_quantity! *= 7 })
    const result = buildForecast(input({ products: [p], inventory: [{ ...inventory("weight_pool", 0),
      metadata: converted ? { stock_unit: "half_gram", stock_conversion_factor: 7 } : {},
    }], settings: settings({ brands: source === "brand" ? { acme: { pack_size: 5, pack_size_unit: "g" } } : {} }) }))
    packs.push(result.items[0].pack_size as any)
  }
  // Dropped setting: the fixture's own product pack (4 units) applies, or none when the product set the 5 g pack.
  // The same physical pack (4 legacy units = 14 g) applies on both sides of conversion.
  expect(packs[0] ?? null).toBe(source === "brand" ? 4 : null)
  expect(packs[1] ?? null).toBe(source === "brand" ? 14 : null)
})

it("keeps product endpoint totals dimension-safe for products drawing on incompatible items", async () => {
  const result = mixedPools()
  result.items.forEach((i) => { i.product_ids.push("combined") })
  jest.mocked(loadLatest).mockResolvedValue({ run: {} as any, items: result.items })
  const json = jest.fn()
  await productForecast({ params: { product_id: "combined" } } as any, { json } as any)
  const totals = json.mock.calls[0][0].totals
  expect(totals.suggested_qty).toBeNull()
  expect(totals.quantities.suggested_qty).toEqual(result.summary.quantity_totals!.suggested)
})

it.each([
  ["shared counts", ["1 unit", "2 units", "4 units"], "units", 8],
  ["shared counts reject grams", ["1 unit", "2 units", "4 units"], "g", 4],
  ["unknown", ["Small", "Medium", "Large"], "units", 4],
  ["mixed", ["3.5g", "2 units", "14g"], "units", 4],
  ["inconsistent weights", ["3.5g", "8g", "14g"], "units", 4],
] as const)("validates supplier dimensions for %s pools", (_name, titles, unit, expected) => {
  const p = pool("stock", [...titles])
  const result = buildForecast(input({ products: [p], inventory: [inventory("stock_pool", 0)],
    settings: settings({ brands: { acme: { pack_size: 8, pack_size_unit: unit } } }),
  }))
  expect(result.items[0].pack_size).toBe(expected)
})
