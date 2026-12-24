import { type CostFacts, planLineSnapshots, resolveSizeCost } from "../size-cost"

const facts = (over: Partial<CostFacts> = {}): CostFacts => ({
  draws: new Map([["eighth", [{ inventory_item_id: "pool", required_quantity: 7 }]], ["gummy", [{ inventory_item_id: "gum", required_quantity: 1 }]], ["roll", [{ inventory_item_id: "rollpool", required_quantity: 1 }]], ["lone", []]]),
  averages: new Map([["pool", { value_micro: 200_000_000_000, units: 896, last_supplier: "Farm A" }], ["gum", { value_micro: 1_000_000_000, units: 4 }]]),
  profiles: new Map([
    ["eighth", { variant_id: "eighth", mode: "in_house" as const, bulk_inventory_item_id: null, bulk_half_grams_per_unit: null, labour_micro: 25_000_000, materials: [{ material_id: "jar", quantity: 1 }, { material_id: "lid", quantity: 1 }] }],
  ]),
  materials: new Map([["jar", { id: "jar", name: "Jar", unit_micro: 45_000_000, active: true }], ["lid", { id: "lid", name: "Lid", unit_micro: 12_000_000, active: true }]]),
  ...over,
})

describe("resolveSizeCost", () => {
  it("eighth from a lb at $2000 with jar, lid and labour", () => {
    const r = resolveSizeCost("eighth", facts())
    expect(r.total_micro).toBe(1_562_500_000 + 57_000_000 + 25_000_000)
    expect(r.supplier).toBe("Farm A")
  })
  it("prepackaged uses the pool average", () => {
    expect(resolveSizeCost("gummy", facts()).total_micro).toBe(250_000_000)
  })
  it("no average yet is incomplete, not zero", () => {
    const r = resolveSizeCost("roll", facts())
    expect(r.total_micro).toBeNull()
    expect(r.incomplete[0]).toMatch(/No cost entered/)
  })
  it("a material whose price was removed makes the size incomplete", () => {
    const r = resolveSizeCost("eighth", facts({ materials: new Map([["jar", { id: "jar", name: "Jar", unit_micro: null, active: true }], ["lid", { id: "lid", name: "Lid", unit_micro: 1, active: false }]]) }))
    expect(r.total_micro).toBeNull()
    expect(r.incomplete).toEqual(expect.arrayContaining(["Jar has no cost yet.", "Lid has no cost yet."]))
  })
  it("an unlinked size is incomplete", () => {
    expect(resolveSizeCost("lone", facts()).incomplete[0]).toMatch(/No stock item/)
  })
})

describe("planLineSnapshots", () => {
  it("multiplies the unit cost by quantity and keeps the breakdown", () => {
    const [a] = planLineSnapshots([{ line_item_id: "li1", variant_id: "eighth", product_id: "p", quantity: 3 }], facts())
    expect(a.parts).toEqual({ bulk_micro: 4_687_500_000, materials_micro: 171_000_000, labour_micro: 75_000_000 })
    expect(a.cost_micro).toBe(4_933_500_000)
  })
  it("a later receipt at a new price does not move a snapshot already taken", () => {
    const before = planLineSnapshots([{ line_item_id: "li1", variant_id: "gummy", product_id: "p", quantity: 2 }], facts())[0]
    const later = facts({ averages: new Map([["gum", { value_micro: 9_000_000_000, units: 4 }]]) })
    const after = planLineSnapshots([{ line_item_id: "li2", variant_id: "gummy", product_id: "p", quantity: 2 }], later)[0]
    expect(before.cost_micro).toBe(500_000_000)
    expect(after.cost_micro).toBe(4_500_000_000)
    // the stored row for li1 is whatever was planned then; planning is a pure function of facts, never of history
    expect(before.cost_micro).not.toBe(after.cost_micro)
  })
  it("unknown lines are null with a reason", () => {
    const rows = planLineSnapshots([{ line_item_id: "a", variant_id: null, product_id: null, quantity: 1 }, { line_item_id: "b", variant_id: "roll", product_id: "p", quantity: 1 }], facts())
    expect(rows.map((r) => r.cost_micro)).toEqual([null, null])
    expect(rows[0].reason).toMatch(/no product size/)
  })
})
