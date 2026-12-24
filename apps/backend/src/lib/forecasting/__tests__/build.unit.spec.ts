import { buildForecast } from "../build"
import { dayKey, dayNumber, weekdayOf } from "../engine"
import { cart, daysAgo, historyStarter, input, inventory, NOW, order, poolProduct, product, settings } from "./fixtures"

const find = (result: ReturnType<typeof buildForecast>, itemId: string) => {
  const item = result.items.find((i) => i.inventory_item_id === itemId)
  if (!item) throw new Error(`no forecast for ${itemId}`)
  return item
}

describe("buildForecast", () => {
  it("counts only paid, not-canceled orders (native or legacy completed); canceled orders never count, paid or not", () => {
    const p = product("A")
    const result = buildForecast(
      input({
        products: [p],
        inventory: [inventory("A_item", 50)],
        orders: [
          historyStarter(),
          order([{ variant: "A_v1", product: "A", qty: 2 }], { daysAgo: 10, paid: "native" }),
          order([{ variant: "A_v1", product: "A", qty: 3 }], { daysAgo: 12, paid: "legacy" }),
          order([{ variant: "A_v1", product: "A", qty: 5 }], { daysAgo: 14, paid: false, status: "canceled" }),
          order([{ variant: "A_v1", product: "A", qty: 7 }], { daysAgo: 15, paid: false, status: "pending" }),
          // Cancelled AFTER payment (refunded, never shipped) is not demand either.
          order([{ variant: "A_v1", product: "A", qty: 1 }], { daysAgo: 16, paid: "legacy", status: "canceled" }),
        ],
      })
    )
    const a = find(result, "A_item")
    expect(a.units_sold).toBe(5)
    expect(a.paid_orders).toBe(2)
    expect(result.summary.history.paid_orders).toBe(2)
  })

  it("measures shared pools in pool units (size x required quantity)", () => {
    const p = poolProduct("P")
    const result = buildForecast(
      input({
        products: [p],
        inventory: [inventory("P_pool", 40, 0, 0, "p-pool")],
        orders: [
          historyStarter(),
          order([{ variant: "P_s1", product: "P", qty: 2 }], { daysAgo: 5 }), // 2 units
          order([{ variant: "P_s2", product: "P", qty: 1 }], { daysAgo: 6 }), // 2 units
          order([{ variant: "P_s4", product: "P", qty: 2 }], { daysAgo: 7 }), // 8 units
        ],
      })
    )
    const item = find(result, "P_pool")
    expect(item.is_pool).toBe(true)
    expect(item.unit_label).toBe("pool units")
    expect(item.units_sold).toBe(12)
    expect(result.items).toHaveLength(1)
    // Cheapest per pool unit: 120 / 4 = 30.
    expect(item.unit_price).toBe(30)
    expect(item.retail_value).toBe(1200)
  })

  it("reads stock at Rapidfire Warehouse only: available = stocked - reserved, position adds incoming", () => {
    const result = buildForecast(input({ products: [product("A")], inventory: [inventory("A_item", 10, 3, 4)], orders: [historyStarter()] }))
    const a = find(result, "A_item")
    expect([a.stocked, a.reserved, a.available, a.incoming, a.position]).toEqual([10, 3, 7, 4, 11])
  })

  it("censors stock-outs: an item at zero is out since its last sale, and those days are excluded", () => {
    // Sold 1/day for the first 20 days of a 60-day history, then ran out.
    const orders = [historyStarter(60)]
    for (let d = 59; d >= 40; d--) orders.push(order([{ variant: "A_v1", product: "A", qty: 1 }], { daysAgo: d }))
    const result = buildForecast(input({ products: [product("A")], inventory: [inventory("A_item", 0)], orders }))
    const a = find(result, "A_item")
    // 20 selling days plus the first day of history (before the first sale, assumed in stock).
    expect(a.in_stock_days).toBe(21)
    expect(a.out_of_stock_days).toBe(39)
    expect(a.stockout_inferred).toBe(true)
    // Without censoring the rate would be 20 / 60 days; with it, about 1 a day.
    expect(a.daily_rate).toBeGreaterThan(0.9)
    expect(a.flags).toEqual(expect.arrayContaining(["out_of_stock", "lost_demand", "needs_reorder"]))
    expect(a.suggested_qty).toBeGreaterThan(0)
  })

  it("recorded stock observations beat the inference (a restock after the last sale)", () => {
    const orders = [historyStarter(30), order([{ variant: "A_v1", product: "A", qty: 2 }], { daysAgo: 25 })]
    const stockHistory = [{ inventory_item_id: "A_item", day: "2026-10-05", available: 4 }]
    const result = buildForecast(input({ products: [product("A")], inventory: [inventory("A_item", 0)], orders, stockHistory }))
    const a = find(result, "A_item")
    // In stock up to the 2026-10-05 observation, out only after it.
    expect(a.out_of_stock_days).toBe(5)
  })

  it("every suggestion carries a confidence level from its sample size", () => {
    const orders = [historyStarter(120)]
    // B: 20 orders over 100 days -> high. A: 1 order -> low.
    for (let i = 0; i < 20; i++) orders.push(order([{ variant: "B_v1", product: "B", qty: 2 }], { daysAgo: 5 + i * 5 }))
    orders.push(order([{ variant: "A_v1", product: "A", qty: 1 }], { daysAgo: 30 }))
    const result = buildForecast(
      input({ products: [product("A"), product("B")], inventory: [inventory("A_item", 1), inventory("B_item", 2)], orders })
    )
    expect(find(result, "B_item").confidence).toBe("high")
    expect(find(result, "A_item").confidence).toBe("low")
    expect(find(result, "A_item").reason).toContain("low confidence")
    expect(result.summary.confidence).toEqual({ low: 1, medium: 0, high: 1 })
    // High confidence uses a statistical safety stock.
    expect(find(result, "B_item").safety_stock).toBeGreaterThan(0)
    expect(find(result, "B_item").reason).toMatch(/^Sells ~2\.\d\/week/)
  })

  it("low confidence falls back to the product's low-stock threshold, rounded to the brand's pack size", () => {
    const orders = [historyStarter(60), order([{ variant: "A_v1", product: "A", qty: 2 }], { daysAgo: 10 })]
    const p = product("A", { metadata: { low_stock_threshold: 6 } })
    const result = buildForecast(
      input({
        products: [p],
        inventory: [inventory("A_item", 4)],
        orders,
        settings: settings({ brands: { acme: { pack_size: 10, lead_time_days: 14 } } }),
      })
    )
    const a = find(result, "A_item")
    expect(a.confidence).toBe("low")
    expect(a.threshold_source).toBe("product")
    expect(a.threshold_triggered).toBe(true)
    expect(a.lead_time_days).toBe(14)
    expect(a.lead_time_source).toBe("brand")
    expect(a.needs_reorder).toBe(true)
    expect(a.suggested_qty % 10).toBe(0)
    expect(a.reason).toContain("at or below low-stock level 6")
  })

  it("the default threshold yields to the history for slow sellers, and never applies without demand", () => {
    const orders = [historyStarter(120), order([{ variant: "A_v1", product: "A", qty: 1 }], { daysAgo: 100 })]
    const result = buildForecast(
      input({
        products: [product("A"), product("Z")],
        inventory: [inventory("A_item", 4), inventory("Z_item", 0)],
        orders,
      })
    )
    const a = find(result, "A_item")
    expect(a.needs_reorder).toBe(false)
    expect(a.flags).toContain("dead_stock")
    const z = find(result, "Z_item")
    expect(z.needs_reorder).toBe(false)
    expect(z.flags).toContain("out_of_stock")
    expect(z.reason).toContain("no demand seen")
  })

  it("flags dead stock, slow movers and trends", () => {
    const orders = [historyStarter(120)]
    // S: sells ~1 per 10 days, 100 on hand -> slow mover.
    for (let d = 5; d < 120; d += 10) orders.push(order([{ variant: "S_v1", product: "S", qty: 1 }], { daysAgo: d }))
    // R: 2 units in the prior 28 days, 10 in the last 28 -> rising.
    for (const d of [35, 50]) orders.push(order([{ variant: "R_v1", product: "R", qty: 1 }], { daysAgo: d }))
    for (const d of [2, 5, 8, 11, 14]) orders.push(order([{ variant: "R_v1", product: "R", qty: 2 }], { daysAgo: d }))
    const result = buildForecast(
      input({
        products: [product("S"), product("R"), product("D")],
        inventory: [inventory("S_item", 100), inventory("R_item", 30), inventory("D_item", 9)],
        orders,
      })
    )
    expect(find(result, "S_item").flags).toContain("slow_mover")
    expect(find(result, "R_item").flags).toContain("rising")
    const d = find(result, "D_item")
    expect(d.flags).toContain("dead_stock")
    expect(d.reason).toMatch(/^No sale in \d+ days of history/)
    expect(result.summary.dead_stock).toBe(1)
    expect(result.summary.dead_never_sold).toBe(1)
    expect(result.summary.dead_stock_value).toBe(180)
  })

  it("new native products borrow half their category's average rate, at low confidence", () => {
    const orders = [historyStarter(120)]
    for (let d = 1; d < 100; d += 2) orders.push(order([{ variant: "A_v1", product: "A", qty: 1 }], { daysAgo: d }))
    const result = buildForecast(
      input({
        products: [product("A"), product("N", { legacyId: null, createdDaysAgo: 3 })],
        inventory: [inventory("A_item", 100), inventory("N_item", 1)],
        orders,
      })
    )
    const n = find(result, "N_item")
    expect(n.flags).toContain("new")
    expect(n.rate_source).toBe("category_average")
    expect(n.confidence).toBe("low")
    expect(n.daily_rate).toBeCloseTo((find(result, "A_item").daily_rate! > 0 ? 50 / 110 : 0) * 0.5, 1)
    expect(n.history_days).toBe(3)
    expect(n.flags).not.toContain("dead_stock")
  })

  it("counts abandoned cart lines (older than 24 h, within 30 days, not completed) in pool units", () => {
    const result = buildForecast(
      input({
        products: [poolProduct("P")],
        inventory: [inventory("P_pool", 10)],
        orders: [historyStarter()],
        carts: [
          cart("c1", [{ variant: "P_s2", qty: 1 }], 48), // 2 units
          cart("c2", [{ variant: "P_s1", qty: 5 }], 2), // too recent
          cart("c3", [{ variant: "P_s1", qty: 5 }], 48, true), // completed
          cart("c4", [{ variant: "P_s1", qty: 5 }], 24 * 40), // too old
        ],
      })
    )
    const item = find(result, "P_pool")
    expect(item.abandoned_cart_units).toBe(2)
    expect(item.flags).toContain("lost_demand")
    expect(result.summary.lost_demand.abandoned_carts).toBe(1)
  })

  it("skips draft products and summarises zero-result searches", () => {
    const result = buildForecast(
      input({
        products: [product("A"), product("X", { status: "draft" })],
        inventory: [inventory("A_item", 5), inventory("X_item", 5)],
        orders: [historyStarter()],
        searchDemand: [
          { query: "blue dream", day: "2026-10-09", searches: 4, zero_result: 4, low_result: 0, sources: ["a1", "b2"] },
          { query: "gummies", day: "2026-10-08", searches: 2, zero_result: 0, low_result: 2 },
          { query: "ancient", day: "2026-08-01", searches: 9, zero_result: 9, low_result: 0 },
        ],
      })
    )
    expect(result.items.map((i) => i.inventory_item_id)).toEqual(["A_item"])
    expect(result.summary.lost_demand.zero_result_searches).toBe(4)
    expect(result.summary.lost_demand.low_result_searches).toBe(2)
    expect(result.summary.lost_demand.top_searches[0]).toEqual({ query: "blue dream", searches: 4, zero_result: 4, sources: 2 })
    // "gummies" has no source information: counted, but never listed.
    expect(result.summary.lost_demand.top_searches).toHaveLength(1)
  })

  it("is deterministic and sorts reorder-now first", () => {
    const orders = [historyStarter(60)]
    for (let d = 1; d < 50; d++) orders.push(order([{ variant: "A_v1", product: "A", qty: 1 }], { daysAgo: d }))
    const make = () =>
      buildForecast(
        input({ products: [product("B"), product("A")], inventory: [inventory("A_item", 3), inventory("B_item", 50)], orders })
      )
    const first = make()
    expect(JSON.stringify(make())).toEqual(JSON.stringify(first))
    expect(first.items[0].inventory_item_id).toBe("A_item")
    expect(first.items[0].needs_reorder).toBe(true)
    expect(first.items[0].reason).toMatch(/^Sells ~6\.\d\/week · 3 days left · lead time 7 days → order \d+$/)
    expect(first.summary.built_at).toBe(new Date(NOW).toISOString())
  })
})

describe("half-gram forecast and removals", () => {
  it("uses grams for stock, paid demand, velocity and retail value; removals are separate", () => {
    const p = poolProduct("W")
    for (const variant of p.variants!) variant.inventory_items![0].required_quantity! *= 7
    const base = input({ products: [p], inventory: [{ ...inventory("W_pool", 896, 56, 0, "w-pool"), metadata: { stock_unit: "half_gram" } }], orders: [historyStarter(), order([{ variant: "W_s1", product: "W", qty: 2 }], { daysAgo: 5 })] })
    const without = find(buildForecast(base), "W_pool")
    const withRemoval = find(buildForecast({ ...base, removals: [{ inventory_item_id: "W_pool", quantity: 896, created_at: daysAgo(5) }] }), "W_pool")
    expect(withRemoval.unit_label).toBe("g")
    expect([withRemoval.stocked, withRemoval.reserved, withRemoval.available]).toEqual([448, 28, 420])
    expect(withRemoval.units_sold).toBe(7)
    expect(withRemoval.daily_rate).toBe(without.daily_rate)
    expect(withRemoval.removed_quantity).toBe(448)
    expect(withRemoval.unit_price).toBeCloseTo(120 / 14)
    expect(withRemoval.retail_value).toBe(3600)
  })
})

it("keeps removal undos separate from paid demand when loading history", async () => {
  const { loadRemovalMovements } = require("../sources")
  const query = { graph: jest.fn(async () => ({ data: [
    { inventory_item_id: "pool", reason: "stock_removed", stocked_before: 1792, stocked_after: 896 },
    { inventory_item_id: "pool", reason: "restock_rollback", stocked_before: 896, stocked_after: 1792, metadata: { removal_reason: "returned_to_supplier" } },
    { inventory_item_id: "pool", reason: "restock_rollback", stocked_before: 2000, stocked_after: 1900, metadata: {} },
  ] })) }
  const rows = await loadRemovalMovements(query, NOW, "warehouse")
  expect(rows).toEqual([{ inventory_item_id: "pool", quantity: 896 }, { inventory_item_id: "pool", quantity: -896 }])
  expect(rows.reduce((sum: number, row: { quantity: number }) => sum + row.quantity, 0)).toBe(0)
})


it.each([
  [undefined, 7, 28], ["legacy_pool_units", 7, 28], ["legacy_pool_units", 2, 8], ["legacy_pool_units", 1, 4], ["g", 7, 14],
  ["units", 7, 14], [undefined, undefined, 14], ["g", undefined, 8],
] as const)("interprets brand packs by explicit unit %s and conversion factor %s", (packUnit, factor, expected) => {
  const p = poolProduct("W", { metadata: { low_stock_threshold: 3, reorder_pack_size: 14, reorder_pack_size_unit: "g" } })
  for (const v of p.variants!) v.inventory_items![0].required_quantity! *= factor ?? 7
  const result = buildForecast(input({ products: [p], inventory: [{ ...inventory("W_pool", 0), metadata: { stock_unit: "half_gram", stock_conversion_factor: factor } }], orders: [historyStarter(), order([{ variant: "W_s1", product: "W", qty: 1 }], { daysAgo: 5 })], settings: settings({ brands: { acme: { pack_size: 8, pack_size_unit: packUnit } } } as any) }))
  expect(result.items[0].suggested_qty).toBe(expected)
})

it("keeps fractional gram supplier packs exact", () => {
  const p = poolProduct("W", { metadata: { low_stock_threshold: 3, reorder_pack_size: 3.5, reorder_pack_size_unit: "g" } })
  for (const v of p.variants!) v.inventory_items![0].required_quantity! *= 7
  const result = buildForecast(input({ products: [p], inventory: [{ ...inventory("W_pool", 0), metadata: { stock_unit: "half_gram" } }], orders: [historyStarter(), order([{ variant: "W_s1", product: "W", qty: 1 }], { daysAgo: 5 })] }))
  expect(result.items[0].suggested_qty % 3.5).toBe(0)
})


it("keeps gram brand settings out of count inventory", () => {
  const result = buildForecast(input({ products: [product("A", { metadata: { low_stock_threshold: 3, reorder_pack_size: 6 } })], inventory: [inventory("A_item", 0)], orders: [historyStarter(), order([{ variant: "A_v1", product: "A", qty: 1 }], { daysAgo: 5 })], settings: settings({ brands: { acme: { pack_size: 8, pack_size_unit: "g" } } } as any) }))
  expect(result.items[0].suggested_qty).toBe(6)
})

it("preserves unmarked product packs on pools converted before unit metadata was added", () => {
  const p = poolProduct("W", { metadata: { low_stock_threshold: 3, reorder_pack_size: 8 } })
  for (const v of p.variants!) v.inventory_items![0].required_quantity! *= 7
  const result = buildForecast(input({ products: [p], inventory: [{ ...inventory("W_pool", 0), metadata: { stock_unit: "half_gram", stock_conversion_factor: 7 } }], orders: [historyStarter(), order([{ variant: "W_s1", product: "W", qty: 1 }], { daysAgo: 5 })] }))
  expect(result.items[0].suggested_qty).toBe(28)
})


it("retains a supplier pack of one explicitly labelled legacy unit after conversion", () => {
  const p = poolProduct("W", { metadata: { low_stock_threshold: 3, reorder_pack_size: 14, reorder_pack_size_unit: "g" } })
  for (const v of p.variants!) v.inventory_items![0].required_quantity! *= 7
  const result = buildForecast(input({ products: [p], inventory: [{ ...inventory("W_pool", 0), metadata: { stock_unit: "half_gram", stock_conversion_factor: 7 } }], orders: [historyStarter(), order([{ variant: "W_s1", product: "W", qty: 1 }], { daysAgo: 5 })], settings: settings({ brands: { acme: { pack_size: 1, pack_size_unit: "legacy_pool_units" } } }) }))
  expect(result.items[0].pack_size).toBe(3.5)
  expect(result.items[0].suggested_qty % 3.5).toBe(0)
})


it.each([
  [undefined, 3.5, 10.5], ["g", 3.5, 3.5], ["g", 3.25, null], ["units", 8, null],
] as const)("keeps product supplier pack %s %s compatible with the forecast unit", (unit, pack, expected) => {
  const p = poolProduct("W", { metadata: { low_stock_threshold: 3, reorder_pack_size: pack, reorder_pack_size_unit: unit } })
  for (const v of p.variants!) v.inventory_items![0].required_quantity! *= 7
  const result = buildForecast(input({ products: [p], inventory: [{ ...inventory("W_pool", 0), metadata: { stock_unit: "half_gram", stock_conversion_factor: 7 } }], orders: [historyStarter(), order([{ variant: "W_s1", product: "W", qty: 1 }], { daysAgo: 5 })] }))
  expect(result.items[0].pack_size).toBe(expected)
})

it("keeps gram product pack quantities out of count inventory", () => {
  const result = buildForecast(input({ products: [product("A", { metadata: { low_stock_threshold: 3, reorder_pack_size: 8, reorder_pack_size_unit: "g" } })], inventory: [inventory("A_item", 0)], orders: [historyStarter(), order([{ variant: "A_v1", product: "A", qty: 1 }], { daysAgo: 5 })] }))
  expect(result.items[0].pack_size).toBe(null)
})


it("keeps a new count item's category forecast unchanged when a legacy flower pool converts", () => {
  const orders = [historyStarter(28)]
  for (let d = 1; d <= 28; d++) {
    orders.push(order([
      { variant: "A_v1", product: "A", qty: 2 },
      { variant: "W_s1", product: "W", qty: 10 },
    ], { daysAgo: d }))
  }
  const base = input({
    products: [product("N", { legacyId: null, createdDaysAgo: 3 }), product("A"), poolProduct("W")],
    inventory: [inventory("N_item", 6), inventory("A_item", 100), inventory("W_pool", 100)],
    orders,
  })
  const before = find(buildForecast(base), "N_item")
  const converted = poolProduct("W")
  for (const variant of converted.variants!) variant.inventory_items![0].required_quantity! *= 7
  const after = find(buildForecast({
    ...base,
    products: [base.products[0], base.products[1], converted],
    inventory: [base.inventory[0], base.inventory[1], {
      ...inventory("W_pool", 700),
      metadata: { stock_unit: "half_gram", stock_conversion_factor: 7 },
    }],
  }), "N_item")

  for (const item of [before, after]) {
    expect(item.rate_source).toBe("category_average")
    expect(item.daily_rate).toBe(1)
    expect(item.days_of_cover).toBe(6)
    expect(item.suggested_qty).toBe(27)
  }
  expect(after).toEqual(before)
})

/** Explicit pack counts, unlike numeric-only legacy size labels. */
function packPool(id: string, isNew = false, baseCount = 1) {
  const p = poolProduct(id, isNew ? { legacyId: null, createdDaysAgo: 3 } : {})
  for (const v of p.variants!) v.title = `${v.inventory_items![0].required_quantity! * baseCount} units`
  return p
}

it.each([1, 2])("retains category borrowing for legacy weight pools with a proven common basis (factor %s)", (factor) => {
  const target = poolProduct("N", { legacyId: null, createdDaysAgo: 3 })
  const peer = poolProduct("A")
  for (const p of [target, peer]) {
    for (const v of p.variants!) v.title = `${Number(v.metadata!.denomination) * factor}oz`
  }
  const orders = [historyStarter(28)]
  for (let d = 1; d <= 28; d++) orders.push(order([{ variant: "A_s1", product: "A", qty: 2 }], { daysAgo: d }))
  const item = find(buildForecast(input({ products: [target, peer],
    inventory: [inventory("N_pool", 6), inventory("A_pool", 100)], orders,
  })), "N_pool")
  expect(item.unit_label).toBe("pool units")
  expect(item.rate_source).toBe("category_average")
  expect(item.daily_rate).toBe(1)
  expect(item.days_of_cover).toBe(6)
  expect(item.suggested_qty).toBe(27)
})

it.each([1, 3, 7])("keeps shared pack category forecasts unchanged by flower conversion (pack basis %s)", (baseCount) => {
  const orders = [historyStarter(28)]
  for (let d = 1; d <= 28; d++) orders.push(order([
    { variant: "A_s1", product: "A", qty: 2 },
    { variant: "W_s1", product: "W", qty: 10 },
  ], { daysAgo: d }))
  const base = input({
    products: [packPool("N", true, baseCount), packPool("A", false, baseCount)],
    inventory: [inventory("N_pool", 6), inventory("A_pool", 100)], orders,
  })
  const isolated = find(buildForecast(base), "N_pool")
  expect(isolated.unit_label).toBe("pool units")
  expect(isolated.daily_rate).toBe(1)
  expect(isolated.days_of_cover).toBe(6)
  expect(isolated.suggested_qty).toBe(27)
  for (const factor of [1, 7]) {
    const flower = poolProduct("W")
    for (const v of flower.variants!) {
      v.title = `${v.metadata!.denomination}oz`
      v.inventory_items![0].required_quantity! *= factor
    }
    const mixed = find(buildForecast({ ...base,
      products: [...base.products, flower],
      inventory: [...base.inventory, { ...inventory("W_pool", 100 * factor),
        metadata: factor === 7 ? { stock_unit: "half_gram" } : {} }],
    }), "N_pool")
    expect(mixed).toEqual(isolated)
  }
})

it.each([1, 40])("keeps shared pack weekday patterns and evidence unchanged by flower conversion (sales %s)", (quantity) => {
  const orders = [historyStarter(56)]
  for (let d = 1; d <= 56; d++) {
    orders.push(order([{ variant: "W_s1", product: "W", qty: 10 }], { daysAgo: d }))
    if (weekdayOf(dayNumber(dayKey(Date.parse(daysAgo(d))))) === 1) {
      orders.push(order([{ variant: "A_s1", product: "A", qty: quantity }], { daysAgo: d }))
    }
  }
  const base = input({ products: [packPool("A")], inventory: [inventory("A_pool", 3)], orders })
  const isolated = find(buildForecast(base), "A_pool")
  if (quantity === 1) expect(isolated.days_of_cover).toBe(3 / isolated.daily_rate!)
  else expect(isolated.days_of_cover).not.toBeCloseTo(3 / isolated.daily_rate!)
  for (const factor of [1, 7]) {
    const flower = poolProduct("W")
    for (const v of flower.variants!) {
      v.title = `${v.metadata!.denomination}oz`
      v.inventory_items![0].required_quantity! *= factor
    }
    const mixed = find(buildForecast({ ...base, products: [...base.products, flower],
      inventory: [...base.inventory, { ...inventory("W_pool", 100 * factor),
        metadata: factor === 7 ? { stock_unit: "half_gram" } : {} }],
    }), "A_pool")
    expect(mixed).toEqual(isolated)
  }
})

it.each(["numeric", "weight", "mixed", "inconsistent", "different pack basis"])("isolates %s pool quantities in category and weekday aggregation", (kind) => {
  const target = kind === "numeric" || kind === "weight" ? poolProduct("N", { legacyId: null, createdDaysAgo: 3 }) : packPool("N", true)
  const foreign = kind === "numeric" || kind === "weight" ? poolProduct("W") : packPool("W", false, kind === "different pack basis" ? 3 : 1)
  if (kind === "weight") {
    for (const v of target.variants!) v.title = `${v.metadata!.denomination}oz`
    for (const v of foreign.variants!) v.title = `${Number(v.metadata!.denomination) * 2}oz`
  }
  if (kind === "mixed") foreign.variants![1].title = "0.25oz"
  if (kind === "inconsistent") foreign.variants![1].title = "3 units"
  const orders = [historyStarter(56)]
  for (let d = 1; d <= 56; d++) {
    orders.push(order([{ variant: "W_s1", product: "W", qty: 10 }], { daysAgo: d }))
    if (weekdayOf(dayNumber(dayKey(Date.parse(daysAgo(d))))) === 1) {
      orders.push(order([{ variant: "N_s1", product: "N", qty: 40 }], { daysAgo: d }))
    }
  }
  // With no target sales, an incompatible pool must not donate a category rate.
  for (const targetSales of [false, true]) {
    const activeTarget = targetSales ? { ...target, created_at: daysAgo(60) } : target
    const base = input({ products: [activeTarget], inventory: [inventory("N_pool", 6)],
      orders: targetSales ? orders : orders.filter((o) => !o.items?.some((i) => i.product_id === "N")),
    })
    const isolated = find(buildForecast(base), "N_pool")
    if (!targetSales) expect(isolated.rate_source).not.toBe("category_average")
    expect(find(buildForecast({ ...base, products: [activeTarget, foreign],
      inventory: [...base.inventory, inventory("W_pool", 100)],
    }), "N_pool")).toEqual(isolated)
  }
})

it.each([
  ["units", "pool units"], ["units", "g"],
  ["pool units", "units"], ["pool units", "g"],
  ["g", "units"], ["g", "pool units"],
])("isolates new %s category fallback from %s donors", (targetUnit, foreignUnit) => {
  const fixture = (id: string, unit: string, isNew = false) => {
    const options = isNew ? { legacyId: null, createdDaysAgo: 3 } : {}
    const p = unit === "units" ? product(id, options) : unit === "pool units" ? packPool(id, isNew) : poolProduct(id, options)
    if (unit === "g") {
      // One smallest size is 1 g, stored as two half-grams.
      for (const variant of p.variants!) variant.inventory_items![0].required_quantity! *= 2
    }
    const itemId = p.variants![0].inventory_items![0].inventory_item_id
    const inv = { ...inventory(itemId, unit === "g" ? 12 : 6), metadata: unit === "g" ? { stock_unit: "half_gram" } : {} }
    return { p, inv, itemId, variantId: p.variants![0].id }
  }
  const target = fixture("N", targetUnit, true)
  const peer = fixture("A", targetUnit)
  const foreign = fixture("W", foreignUnit)
  const orders = [historyStarter(28)]
  for (let d = 1; d <= 28; d++) {
    orders.push(order([
      { variant: peer.variantId, product: peer.p.id, qty: 2 },
      { variant: foreign.variantId, product: foreign.p.id, qty: 10 },
    ], { daysAgo: d }))
  }
  const base = input({ products: [target.p, peer.p], inventory: [target.inv, peer.inv], orders })
  const isolated = find(buildForecast(base), target.itemId)
  const mixed = find(buildForecast({ ...base, products: [...base.products, foreign.p], inventory: [...base.inventory, foreign.inv] }), target.itemId)
  expect(isolated.unit_label).toBe(targetUnit)
  expect(isolated.rate_source).toBe("category_average")
  expect(isolated.daily_rate).toBe(1)
  expect(isolated.days_of_cover).toBe(6)
  expect(isolated.suggested_qty).toBe(27)
  expect(mixed).toEqual(isolated)

  // An incompatible donor alone must never supply a category fallback.
  const withoutPeer = input({ products: [target.p], inventory: [target.inv], orders })
  const noPeer = find(buildForecast(withoutPeer), target.itemId)
  expect(noPeer.rate_source).not.toBe("category_average")
  expect(find(buildForecast({ ...withoutPeer, products: [target.p, foreign.p], inventory: [target.inv, foreign.inv] }), target.itemId)).toEqual(noPeer)
})

it.each([1, 7])("isolates count coverage from legacy and converted flower pools (factor %s)", (factor) => {
  const flower = poolProduct("W")
  for (const variant of flower.variants!) variant.inventory_items![0].required_quantity! *= factor
  const orders = [historyStarter(56)]
  for (let d = 1; d <= 56; d++) {
    orders.push(order([{ variant: "A_v1", product: "A", qty: 10 }], { daysAgo: d }))
    if (weekdayOf(dayNumber(dayKey(Date.parse(daysAgo(d))))) === 1) {
      orders.push(order([{ variant: "W_s1", product: "W", qty: 1 }], { daysAgo: d }))
    }
  }
  const base = input({ products: [product("A")], inventory: [inventory("A_item", 23)], orders })
  const isolated = find(buildForecast(base), "A_item")
  const mixed = find(buildForecast({ ...base, products: [...base.products, flower], inventory: [
    ...base.inventory,
    { ...inventory("W_pool", 100 * factor), metadata: factor === 7 ? { stock_unit: "half_gram" } : {} },
  ] }), "A_item")
  expect(isolated.days_of_cover).toBeCloseTo(2.3)
  expect(mixed.days_of_cover).toBe(isolated.days_of_cover)
  expect(mixed.flags).toEqual(isolated.flags)
})

it.each([1, 12])("isolates gram coverage and its weekday evidence threshold from count sales (quantity %s)", (quantity) => {
  const flower = poolProduct("W")
  for (const variant of flower.variants!) variant.inventory_items![0].required_quantity! *= 7
  const orders = [historyStarter(56)]
  for (let d = 1; d <= 56; d++) {
    orders.push(order([{ variant: "A_v1", product: "A", qty: 10 }], { daysAgo: d }))
    if (weekdayOf(dayNumber(dayKey(Date.parse(daysAgo(d))))) === 1) {
      orders.push(order([{ variant: "W_s1", product: "W", qty: quantity }], { daysAgo: d }))
    }
  }
  const base = input({ products: [flower], inventory: [{ ...inventory("W_pool", 3), metadata: { stock_unit: "half_gram" } }], orders })
  const isolated = find(buildForecast(base), "W_pool")
  const mixed = find(buildForecast({ ...base, products: [...base.products, product("A")], inventory: [...base.inventory, inventory("A_item", 23)] }), "W_pool")
  expect(isolated.days_of_cover).not.toBeNull()
  if (quantity === 1) expect(isolated.days_of_cover).toBe(1.5 / isolated.daily_rate!)
  else expect(isolated.days_of_cover).not.toBeCloseTo(1.5 / isolated.daily_rate!)
  expect(mixed.days_of_cover).toBe(isolated.days_of_cover)
})

it.each([
  ["2026-04-14T06:59:59.999Z", 0],
  ["2026-04-14T07:00:00.000Z", 8],
  ["2026-10-11T06:59:59.999Z", 8],
  ["2026-10-11T07:00:00.000Z", 0],
  ["2026-10-12T07:00:00.000Z", 0],
  ["invalid", 0],
  [undefined, 0],
] as const)("limits signed removals to complete LA history dates: %s", (createdAt, expected) => {
  const result = buildForecast(input({
    products: [product("A")], inventory: [inventory("A_item", 50)], orders: [historyStarter(200)],
    removals: [
      { inventory_item_id: "A_item", quantity: 10, created_at: createdAt },
      { inventory_item_id: "A_item", quantity: -2, created_at: createdAt },
    ],
  }))
  expect(find(result, "A_item").history_days).toBe(180)
  expect(find(result, "A_item").removed_quantity).toBe(expected)
})

it.each([false, true])("starts removal history at the applicable store or native product date (native %s)", (native) => {
  const result = buildForecast(input({
    products: [product("A", { legacyId: native ? null : "legacy_A", createdDaysAgo: 3 })],
    inventory: [inventory("A_item", 50)], orders: [historyStarter(10)],
    removals: [
      { inventory_item_id: "A_item", quantity: 100, created_at: daysAgo(11) },
      { inventory_item_id: "A_item", quantity: 10, created_at: daysAgo(4) },
      { inventory_item_id: "A_item", quantity: 2, created_at: daysAgo(3) },
      { inventory_item_id: "A_item", quantity: -1, created_at: daysAgo(1) },
    ],
  }))
  expect(find(result, "A_item").removed_quantity).toBe(native ? 1 : 11)
})
