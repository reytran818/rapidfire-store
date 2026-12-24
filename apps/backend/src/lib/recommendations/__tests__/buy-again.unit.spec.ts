import { aggregateHistory, buildBuyAgainCards, summarizeRecentOrders } from "../buy-again"
import { DAY, NOW, order, row, snapshotOf } from "./fixtures"

it.each([
  { name: "authorized Cash App", payment_collections: [{ status: "completed", payments: [{ provider_id: "pp_cashapp_default", amount: 40 }] }], total: 40, eligible: false },
  { name: "partial capture", payment_collections: [{ payments: [{ provider_id: "pp_cashapp_default", amount: 40, captures: [{ amount: 20 }] }] }], total: 40, eligible: false },
  { name: "mixed captured and uncaptured", payment_collections: [{ payments: [{ provider_id: "pp_cashapp_default", amount: 20, captured_at: "2026-01-01" }, { provider_id: "pp_cashapp_default", amount: 20 }] }], total: 40, eligible: false },
  { name: "canceled capture", payment_collections: [{ payments: [{ provider_id: "pp_cashapp_default", amount: 40, captured_at: "2026-01-01", canceled_at: "2026-01-02" }] }], total: 40, eligible: false },
  { name: "raw zero amount", payment_collections: [{ payments: [{ provider_id: "pp_cashapp_default", amount: 40, raw_amount: { value: "0" }, captured_at: "2026-01-01" }] }], total: 40, eligible: false },
  { name: "verified capture", payment_collections: [{ payments: [{ provider_id: "pp_cashapp_default", amount: 40, captured_at: "2026-01-01" }] }], total: null, eligible: true },
  { name: "free order", payment_collections: [], total: 0, eligible: true },
  { name: "unknown total", payment_collections: [], total: null, eligible: false },
])("bases purchase claims on the shared paid rule for $name", ({ eligible, ...facts }) => {
  const snap = snapshotOf([row("A")])
  const history = [{ ...order("o", { lines: ["A"] }), ...facts }] as never
  expect(aggregateHistory(history, snap, NOW)).toHaveLength(eligible ? 1 : 0)
  expect(summarizeRecentOrders(history, snap, null, 3)).toHaveLength(eligible ? 1 : 0)
})

describe("aggregateHistory / Buy again ranking", () => {
  const rows = [
    row("OLD_FREQUENT"),
    row("NEW_ONCE"),
    row("MID"),
    row("LEGACY", { legacyId: "legacyL", sizes: [{ id: "L_s", denomination: 0.125 }, { id: "L_b", denomination: 0.5 }] }),
  ]
  const snap = snapshotOf(rows)

  it("ranks by frequency and recency together, newest first on ties", () => {
    const orders = [
      order("o1", { daysAgo: 200, lines: ["OLD_FREQUENT"] }),
      order("o2", { daysAgo: 150, lines: ["OLD_FREQUENT"] }),
      order("o3", { daysAgo: 100, lines: ["OLD_FREQUENT", "MID"] }),
      order("o4", { daysAgo: 2, lines: ["NEW_ONCE"] }),
    ]
    const entries = aggregateHistory(orders, snap, NOW)
    expect(entries.map((e) => e.product_id)).toEqual(["OLD_FREQUENT", "NEW_ONCE", "MID"])
    // three orders beat one recent order; one recent order beats one older order
    expect(entries[0]).toMatchObject({ orders: 3, last_order_id: "o3" })
  })

  it("keeps the size and quantity of the most recent order", () => {
    const orders = [
      order("old", { daysAgo: 90, lines: [{ product: "LEGACY", variant: "L_s", quantity: 1 }] }),
      order("new", { daysAgo: 5, lines: [{ product: "LEGACY", variant: "L_b", quantity: 3 }] }),
    ]
    const [entry] = aggregateHistory(orders, snap, NOW)
    expect(entry).toMatchObject({ last_variant_id: "L_b", last_quantity: 3, orders: 2, quantity: 4 })
  })

  it("skips unpaid pending and canceled orders but keeps captured history", () => {
    const orders = [
      order("cancelled", { daysAgo: 1, status: "canceled", paid: false, lines: ["NEW_ONCE"] }),
      order("pending", { daysAgo: 3, status: "pending", paid: false, lines: ["MID"] }),
      order("refunded", { daysAgo: 4, status: "canceled", paid: true, lines: ["OLD_FREQUENT"] }),
    ]
    const ids = aggregateHistory(orders, snap, NOW).map((e) => e.product_id)
    expect(ids).not.toContain("NEW_ONCE")
    expect(ids.sort()).toEqual(["OLD_FREQUENT"])
  })

  it("includes imported legacy orders, matching lines by legacy product id", () => {
    const orders = [
      order("legacy", { daysAgo: 30, lines: [{ legacyProduct: "legacyL", legacyDenomination: 0.5, quantity: 2 }] }),
    ]
    const [entry] = aggregateHistory(orders, snap, NOW)
    expect(entry).toMatchObject({ product_id: "LEGACY", last_variant_id: "L_b", last_quantity: 2 })
  })
})

describe("buildBuyAgainCards", () => {
  const rows = [
    row("A", { brand: "zatomic", sizes: [{ id: "A_s", denomination: 0.125, price: 40 }, { id: "A_m", denomination: 0.25, price: 70 }, { id: "A_l", denomination: 1, price: 200 }] }),
    row("GONE"),
    row("SOLDOUT"),
  ]

  it("returns lightweight cards with the last-bought size and its current price", () => {
    const snap = snapshotOf(rows)
    const entries = aggregateHistory([order("o", { lines: [{ product: "A", variant: "A_m" }] })], snap, NOW)
    const [card] = buildBuyAgainCards(entries, snap, null, 12)
    expect(card).toMatchObject({
      id: "A",
      handle: "a",
      title: "A",
      brand: "Zatomic",
      strain_type: "hybrid",
      in_stock: true,
      variant: { id: "A_m", price: 70, in_stock: true, denomination: 0.25, unit: "oz" },
      alternative_variant: null,
      times_ordered: 1,
    })
    expect(Object.keys(card)).not.toContain("metadata")
  })

  it("drops unpublished products and products with nothing in stock", () => {
    const snap = snapshotOf(rows, [], ["SOLDOUT_v1"])
    const entries = aggregateHistory(
      [order("o", { lines: ["A", "SOLDOUT", "ARCHIVED"] }), order("o2", { lines: ["GONE"] })],
      snap,
      NOW
    )
    const ids = buildBuyAgainCards(entries, snap, null, 12).map((c) => c.id)
    expect(ids).toContain("A")
    expect(ids).toContain("GONE")
    expect(ids).not.toContain("SOLDOUT")
    expect(ids).not.toContain("ARCHIVED")
  })

  it("offers the nearest in-stock size when the last-bought size is gone", () => {
    const snap = snapshotOf(rows, [], ["A_m"])
    const entries = aggregateHistory([order("o", { lines: [{ product: "A", variant: "A_m" }] })], snap, NOW)
    const [card] = buildBuyAgainCards(entries, snap, null, 12)
    expect(card.variant).toMatchObject({ id: "A_m", in_stock: false })
    expect(card.alternative_variant?.id).toBe("A_s") // 0.125 is nearer to 0.25 than 1 is
  })

  it("applies live stock and price over the snapshot", () => {
    const snap = snapshotOf(rows)
    const entries = aggregateHistory([order("o", { lines: [{ product: "A", variant: "A_s" }] })], snap, NOW)
    const live = new Map([
      ["A_s", { price: 55, in_stock: false }],
      ["A_m", { price: 70, in_stock: true }],
    ])
    const [card] = buildBuyAgainCards(entries, snap, live, 12)
    expect(card.variant).toMatchObject({ id: "A_s", price: 55, in_stock: false })
    expect(card.alternative_variant?.id).toBe("A_m")
  })

  it("respects the limit", () => {
    const many = Array.from({ length: 6 }, (_, i) => row(`P${i}`))
    const snap = snapshotOf(many)
    const entries = aggregateHistory([order("o", { lines: many.map((m) => m.id) })], snap, NOW)
    expect(buildBuyAgainCards(entries, snap, null, 4)).toHaveLength(4)
  })
})

describe("summarizeRecentOrders", () => {
  it("lists eligible orders newest first with how many lines are still available", () => {
    const snap = snapshotOf([row("A"), row("B")], [], ["B_v1"])
    const orders = [
      order("old", { daysAgo: 50, lines: ["A"] }),
      order("new", { daysAgo: 1, lines: ["A", "B"] }),
      order("cancelled", { daysAgo: 0, status: "canceled", paid: false, lines: ["A"] }),
    ]
    const out = summarizeRecentOrders(orders, snap, null, 3)
    expect(out.map((o) => o.order_id)).toEqual(["new", "old"])
    expect(out[0]).toMatchObject({ line_count: 2, available_count: 1 })
    expect(new Date(NOW - DAY).toISOString()).toBe(out[0].placed_at)
  })
})
