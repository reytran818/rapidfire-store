import { makeUnitsCost, marginAt, sizeUnitCost } from "../unit-cost"

const lbAt = (dollars: number) => ({ value_micro: dollars * 100_000_000, units: 896 }) // one lb of half-grams

describe("sizeUnitCost", () => {
  it("prepackaged: pool average x draw", () => {
    const r = sizeUnitCost({
      mode: "prepackaged",
      draws: [{ average: { value_micro: 1_000_000_000, units: 4 }, required_quantity: 1 }],
      materials: [],
      labour_micro: null,
    })
    expect(r.total_micro).toBe(250_000_000)
    expect(r.incomplete).toEqual([])
  })

  it("an eighth from a lb at $2000: 7 half-grams, plus jar, lid, label and labour", () => {
    const r = sizeUnitCost({
      mode: "in_house",
      draws: [{ average: lbAt(2000), required_quantity: 7 }],
      materials: [
        { material_id: "a", name: "Jar", quantity: 1, unit_micro: 45_000_000 },
        { material_id: "b", name: "Lid", quantity: 1, unit_micro: 12_000_000 },
        { material_id: "c", name: "Label", quantity: 1, unit_micro: 8_000_000 },
      ],
      labour_micro: 25_000_000,
    })
    // 3.5 g of a $2000 lb = 7/896*2000 = $15.625 ; materials 0.65 ; labour 0.25
    expect(r.parts).toEqual({ bulk_micro: 1_562_500_000, materials_micro: 65_000_000, labour_micro: 25_000_000 })
    expect(r.total_micro).toBe(1_652_500_000)
  })

  it("pre-roll with cone and tube", () => {
    const r = sizeUnitCost({
      mode: "in_house",
      draws: [{ average: lbAt(1000), required_quantity: 2 }], // 1 g
      materials: [
        { material_id: "cone", name: "Cone", quantity: 1, unit_micro: 6_000_000 },
        { material_id: "tube", name: "Tube", quantity: 1, unit_micro: 14_000_000 },
      ],
      labour_micro: null,
    })
    // 1 g at $1000/lb = 2/896*1000 = 2.232142857 -> 223214286 ; + 0.20
    expect(r.parts?.bulk_micro).toBe(223_214_286)
    expect(r.total_micro).toBe(223_214_286 + 20_000_000)
  })

  it("a missing material or missing bulk cost is incomplete, never a number", () => {
    const noPrice = sizeUnitCost({
      mode: "in_house",
      draws: [{ average: lbAt(2000), required_quantity: 7 }],
      materials: [{ material_id: "a", name: "Jar", quantity: 1, unit_micro: null }],
      labour_micro: null,
    })
    expect(noPrice.total_micro).toBeNull()
    expect(noPrice.incomplete).toContain("Jar has no cost yet.")
    const noBulk = sizeUnitCost({ mode: "in_house", draws: [{ average: null, required_quantity: 7 }], materials: [{ material_id: "a", name: "Jar", quantity: 1, unit_micro: 1 }], labour_micro: null })
    expect(noBulk.total_micro).toBeNull()
    const noMaterials = sizeUnitCost({ mode: "in_house", draws: [{ average: lbAt(2000), required_quantity: 7 }], materials: [], labour_micro: null })
    expect(noMaterials.incomplete).toContain("No packaging materials chosen.")
    const none = sizeUnitCost({ mode: "prepackaged", draws: [{ average: null, required_quantity: 1 }], materials: [], labour_micro: null })
    expect(none.total_micro).toBeNull()
  })

  it("a pack pool made in house already carries materials and labour", () => {
    const r = sizeUnitCost({
      mode: "in_house",
      carried_in_pool: true,
      draws: [{ average: { value_micro: 500_000_000, units: 2 }, required_quantity: 1 }],
      materials: [{ material_id: "x", name: "Cone", quantity: 1, unit_micro: 99_999 }],
      labour_micro: 999,
    })
    expect(r.total_micro).toBe(250_000_000)
  })
})

describe("marginAt", () => {
  it("margin on price", () => {
    expect(marginAt(2500, 1_652_500_000)).toEqual({ profit_cents: 848, margin_percent: 33.9 })
  })
  it("unknown cost or price is null, not 100%", () => {
    expect(marginAt(2500, null)).toEqual({ profit_cents: null, margin_percent: null })
    expect(marginAt(null, 100)).toEqual({ profit_cents: null, margin_percent: null })
    expect(marginAt(0, 100)).toEqual({ profit_cents: null, margin_percent: null })
  })
})

describe("makeUnitsCost", () => {
  it("carries bulk + materials + labour per unit", () => {
    const r = makeUnitsCost({
      bulk_average: lbAt(1000),
      bulk_half_grams_per_unit: 2,
      quantity: 100,
      materials: [{ material_id: "cone", name: "Cone", quantity: 1, unit_micro: 6_000_000 }, { material_id: "tube", name: "Tube", quantity: 1, unit_micro: 14_000_000 }],
      labour_micro: 10_000_000,
    })
    expect(r).toEqual({
      total_micro: 22_321_428_571 + 600_000_000 + 1_400_000_000 + 1_000_000_000,
      parts: { bulk_micro: 22_321_428_571, materials_micro: 2_000_000_000, labour_micro: 1_000_000_000 },
    })
  })
  it("refuses when the bulk has no cost or a material has none", () => {
    expect(makeUnitsCost({ bulk_average: null, bulk_half_grams_per_unit: 2, quantity: 1, materials: [], labour_micro: null })).toEqual({ error: "The bulk stock has no cost yet. Receive it with a cost first." })
    expect(makeUnitsCost({ bulk_average: lbAt(1), bulk_half_grams_per_unit: 2, quantity: 1, materials: [{ material_id: "a", name: "Cone", quantity: 1, unit_micro: null }], labour_micro: null })).toEqual({ error: "Cone has no cost yet." })
  })
})
