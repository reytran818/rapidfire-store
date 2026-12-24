import { rankAlsoBought } from "../also-bought"
import { order, row, snapshotOf } from "./fixtures"

const flower = ["cat_flower", "flower", "Flower"] as [string, string, string]
const vapes = ["cat_vapes", "vapes", "Vapes"] as [string, string, string]

describe("rankAlsoBought", () => {
  const rows = [
    row("SRC", { brand: "zatomic", tier: "aaa", price: 40 }),
    row("PAIR1", { category: vapes, price: 30 }),
    row("PAIR2", { category: vapes, price: 35 }),
    row("SAMEBRAND", { brand: "zatomic", price: 42 }),
    row("SAMETIER", { tier: "aaa", price: 41 }),
    row("CHEAP", { tier: "aa", price: 5 }),
    row("PRICEY", { tier: "aa", price: 400 }),
    row("OOS", { brand: "zatomic", price: 40, stock: false }),
    row("EDIBLE", { category: ["cat_edibles", "edibles", "Edibles"], price: 40 }),
  ]
  const orders = [
    order("1", { lines: ["SRC", "PAIR1", "PAIR2"] }),
    order("2", { lines: ["SRC", "PAIR1"] }),
    order("3", { lines: ["SRC", "PAIR2"] }),
  ]

  it("puts co-purchased products first, marked as co_purchase", () => {
    const snap = snapshotOf(rows, orders, ["OOS_v1"])
    const out = rankAlsoBought(snap, "SRC", { limit: 4 })
    expect(out.slice(0, 2).map((r) => r.product.id).sort()).toEqual(["PAIR1", "PAIR2"])
    expect(out.slice(0, 2).every((r) => r.basis === "co_purchase")).toBe(true)
    expect(out.slice(2).every((r) => r.basis === "similar")).toBe(true)
  })

  it("falls back to same category, then brand/tier, similar price without stale stock exclusions when there are no pairs", () => {
    const snap = snapshotOf(rows, [], ["OOS_v1"])
    const out = rankAlsoBought(snap, "SRC", { limit: 8 })
    const ids = out.map((r) => r.product.id)
    expect(ids).not.toContain("SRC")
    expect(ids).toContain("OOS") // candidate stock is checked live by the service
    expect(ids[0]).toBe("OOS") // exact price match, even when snapshot stock is stale
    expect(ids.indexOf("SAMETIER")).toBeLessThan(ids.indexOf("CHEAP"))
    expect(ids.indexOf("CHEAP")).toBeLessThan(ids.indexOf("PRICEY") + 1)
    // other categories only after every same-category candidate
    expect(ids.indexOf("EDIBLE")).toBeGreaterThan(ids.indexOf("PRICEY"))
    expect(out[0].reason).toBe("More from Zatomic")
  })

  it("is never empty: a single-product category still gets a full rail", () => {
    const snap = snapshotOf([row("ONLY", { category: flower }), ...rows.slice(1)], [])
    expect(rankAlsoBought(snap, "ONLY", { limit: 5 })).toHaveLength(5)
  })

  it("never returns more than exist, excluded ids or the product itself", () => {
    const snap = snapshotOf([row("A"), row("B")], [])
    const out = rankAlsoBought(snap, "A", { limit: 10, exclude: new Set(["B"]) })
    expect(out).toEqual([])
    expect(rankAlsoBought(snap, "A", { limit: 10 }).map((r) => r.product.id)).toEqual(["B"])
  })

  it("answers an unknown product id with popular candidates", () => {
    const snap = snapshotOf(rows, orders, ["OOS_v1"])
    const out = rankAlsoBought(snap, "does_not_exist", { limit: 3 })
    expect(out).toHaveLength(3)
    expect(out.every((r) => r.basis === "popular")).toBe(true)
  })

  it("retains a co-purchased partner for the current stock check", () => {
    const snap = snapshotOf(rows, orders, ["PAIR1_v1"])
    const ids = rankAlsoBought(snap, "SRC", { limit: 3 }).map((r) => r.product.id)
    expect(ids[0]).toBe("PAIR1")
    expect(ids).toContain("PAIR2")
  })

  it("is deterministic", () => {
    const snap = snapshotOf(rows, orders)
    const a = rankAlsoBought(snap, "SRC", { limit: 8 }).map((r) => r.product.id)
    const b = rankAlsoBought(snap, "SRC", { limit: 8 }).map((r) => r.product.id)
    expect(a).toEqual(b)
  })

  it("does not use a single customer's repeat purchases as a pattern", () => {
    const solo = [
      order("1", { customer: "same", lines: ["SRC", "EDIBLE"] }),
      order("2", { customer: "same", lines: ["SRC", "EDIBLE"] }),
    ]
    const out = rankAlsoBought(snapshotOf(rows, solo), "SRC", { limit: 8 })
    expect(out.find((r) => r.product.id === "EDIBLE")?.basis).toBe("similar")
    expect(out.some((r) => r.basis === "co_purchase")).toBe(false)
  })
})
