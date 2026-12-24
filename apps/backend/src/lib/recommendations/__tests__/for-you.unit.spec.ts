import { aggregateHistory } from "../buy-again"
import { buildProfile, rankForYou } from "../for-you"
import { NOW, order, row, snapshotOf } from "./fixtures"

const vapes = ["cat_vapes", "vapes", "Vapes"] as [string, string, string]
const edibles = ["cat_edibles", "edibles", "Edibles"] as [string, string, string]
const EFFECT_WORDS = /relax|sleep|energ|uplift|calm|focus|creativ|euphori|pain|anxiety|stress|insomnia|cure|treat|medic/i

describe("For you", () => {
  const rows = [
    row("ZATOMIC", { title: "Zatomic", brand: "zatomic", tier: "aaa", strain: "indica", price: 40 }),
    row("ZATOMIC2", { title: "Zatomic Two", brand: "zatomic", tier: "aaa", strain: "indica", price: 42 }),
    row("INDICA_FLOWER", { title: "Purple Indica", tier: "aaa", strain: "indica", price: 38 }),
    row("SATIVA_FLOWER", { title: "Green Sativa", tier: "aa", strain: "sativa", price: 120 }),
    row("VAPE1", { title: "Vape One", category: vapes, strain: "hybrid", price: 35 }),
    row("VAPE2", { title: "Vape Two", category: vapes, strain: "hybrid", price: 36 }),
    row("EDIBLE1", { title: "Gummies", category: edibles, price: 20 }),
    row("SOLD_OUT", { title: "Sold Out", brand: "zatomic", price: 40 }),
  ]
  const snap = snapshotOf(rows, [], ["SOLD_OUT_v1"])
  const boughtZatomic = [order("o", { daysAgo: 3, lines: ["ZATOMIC"] })]

  it("blends category, brand, strain type and price from purchases", () => {
    const history = aggregateHistory(boughtZatomic, snap, NOW)
    const profile = buildProfile(snap, history, [])
    const ranked = rankForYou(snap, profile, { limit: 7 })
    const ids = ranked.map((r) => r.product.id)
    expect(ids[0]).toBe("ZATOMIC2") // same brand, tier, strain, price
    expect(ids.indexOf("INDICA_FLOWER")).toBeLessThan(ids.indexOf("SATIVA_FLOWER"))
    expect(ids).not.toContain("ZATOMIC") // already bought: that is Buy again
    expect(ids).toContain("SOLD_OUT") // current stock is checked after ranking
  })

  it("explains each pick without effect claims", () => {
    const history = aggregateHistory(boughtZatomic, snap, NOW)
    const ranked = rankForYou(snap, buildProfile(snap, history, ["VAPE1"]), { limit: 8 })
    const reasons = ranked.map((r) => r.reason)
    expect(reasons[0]).toBe("Because you bought Zatomic")
    for (const reason of reasons) {
      expect(reason.length).toBeGreaterThan(0)
      expect(reason).not.toMatch(EFFECT_WORDS)
    }
    expect(reasons).toContain("Popular in Edibles")
    expect(ranked.find((r) => r.product.id === "VAPE2")?.reason).toBe("Because you viewed Vape One")
  })

  it("works for an anonymous session from the recently viewed list alone", () => {
    const profile = buildProfile(snap, [], ["VAPE1"])
    expect(profile.empty).toBe(false)
    const ranked = rankForYou(snap, profile, { limit: 3 })
    expect(ranked[0].product.id).toBe("VAPE2")
    expect(ranked.map((r) => r.product.id)).not.toContain("VAPE1")
  })

  it("falls back to popular products across categories with no signals", () => {
    const orders = [
      order("a", { lines: ["EDIBLE1", "VAPE1"] }),
      order("b", { lines: ["EDIBLE1", "VAPE1"] }),
      order("c", { lines: ["EDIBLE1"] }),
    ]
    const cold = snapshotOf(rows, orders)
    const ranked = rankForYou(cold, buildProfile(cold, [], []), { limit: 4 })
    expect(ranked[0].product.id).toBe("EDIBLE1")
    expect(ranked.every((r) => r.basis === "popular")).toBe(true)
    expect(new Set(ranked.map((r) => r.product.category_id)).size).toBeGreaterThan(1)
  })

  it("adds variety: it does not return only one category or brand", () => {
    const history = aggregateHistory([order("o", { daysAgo: 1, lines: ["ZATOMIC"] })], snap, NOW)
    const ranked = rankForYou(snap, buildProfile(snap, history, []), { limit: 6 })
    expect(new Set(ranked.map((r) => r.product.category_id)).size).toBeGreaterThan(1)
  })

  it("is deterministic and recency weighs more than age", () => {
    const history = aggregateHistory(boughtZatomic, snap, NOW)
    const a = rankForYou(snap, buildProfile(snap, history, ["VAPE1"]), { limit: 8 }).map((r) => r.product.id)
    const b = rankForYou(snap, buildProfile(snap, history, ["VAPE1"]), { limit: 8 }).map((r) => r.product.id)
    expect(a).toEqual(b)

    const stale = aggregateHistory([order("o", { daysAgo: 700, lines: ["ZATOMIC"] })], snap, NOW)
    expect(buildProfile(snap, stale, []).anchors[0].weight).toBeLessThan(buildProfile(snap, history, []).anchors[0].weight)
  })
})
