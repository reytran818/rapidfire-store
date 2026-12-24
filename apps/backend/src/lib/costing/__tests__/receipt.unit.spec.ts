import { applyReceipt, costOfUnits, parseCostUnit, planReceiptUndo, receiptCost, unitMicro } from "../receipt"
import { CostInputError } from "../micro"

describe("receiptCost: flower by weight", () => {
  it("1 lb at $2,000 per lb is $2,000 total", () => {
    const r = receiptCost({ cost: "2000", cost_unit: "lb", units: 896, stock_unit: "half_gram" })
    expect(r.total_micro).toBe(200_000_000_000)
  })
  it("the same lot priced per oz or per g gives the same total", () => {
    const perOz = receiptCost({ cost: "125", cost_unit: "oz", units: 896, stock_unit: "half_gram" })
    expect(perOz.total_micro).toBe(16 * 125 * 100_000_000)
    const perG = receiptCost({ cost: "4.4643", cost_unit: "g", units: 896, stock_unit: "half_gram" })
    expect(perG.total_micro).toBe(448 * 446_430_000)
  })
  it("defaults the cost unit to the row's weight unit", () => {
    const r = receiptCost({ cost: "100", units: 56, stock_unit: "half_gram", row_unit: "oz" })
    expect(r.cost_unit).toBe("oz")
    expect(r.total_micro).toBe(100 * 100_000_000)
  })
  it("rounds the total once, not per half-gram", () => {
    // $1000/lb on 1 half-gram: 1e11 micro / 896 = 111607142.857 -> 111607143
    expect(receiptCost({ cost: "1000", cost_unit: "lb", units: 1, stock_unit: "half_gram" }).total_micro).toBe(111_607_143)
    // 896 of them: exact
    expect(receiptCost({ cost: "1000", cost_unit: "lb", units: 896, stock_unit: "half_gram" }).total_micro).toBe(100_000_000_000)
  })
  it("refuses a missing or wrong unit", () => {
    expect(() => parseCostUnit("", "half_gram")).toThrow(CostInputError)
    expect(() => parseCostUnit("unit", "half_gram")).toThrow(CostInputError)
    expect(() => parseCostUnit("lb", null)).toThrow(CostInputError)
    expect(() => parseCostUnit("furlong", null)).toThrow(CostInputError)
  })
})

describe("receiptCost: packs", () => {
  it("cost per unit times units", () => {
    expect(receiptCost({ cost: "4.25", units: 40 }).total_micro).toBe(40 * 425_000_000)
  })
  it("a size using 6 pool units costs per size, so each pool unit is a sixth", () => {
    // 2 sizes of 6 pool units each = 12 pool units received, $30 per size = $60 total
    expect(receiptCost({ cost: "30", units: 12, factor: 6 }).total_micro).toBe(60 * 100_000_000)
  })
  it("zero cost is a known cost (samples)", () => {
    expect(receiptCost({ cost: "0", units: 5 }).total_micro).toBe(0)
  })
})

describe("weighted average with mixed lots", () => {
  const lot1 = receiptCost({ cost: "1800", cost_unit: "lb", units: 896, stock_unit: "half_gram" }).total_micro
  const lot2 = receiptCost({ cost: "2200", cost_unit: "lb", units: 896, stock_unit: "half_gram" }).total_micro

  it("first costed receipt sets the average to its own cost", () => {
    const e = applyReceipt(null, 0, 896, lot1)
    expect(e.after).toEqual({ value_micro: lot1, units: 896 })
  })
  it("two full lots of equal size average to the midpoint per lb", () => {
    const first = applyReceipt(null, 0, 896, lot1).after
    const second = applyReceipt(first, 896, 896, lot2).after!
    expect(second.units).toBe(1792)
    // 1 lb = 896 half-grams at the average = $2000
    expect(costOfUnits(second, 896)).toBe(2000 * 100_000_000)
  })
  it("sales between lots change the weighting, not the average", () => {
    const first = applyReceipt(null, 0, 896, lot1).after
    // 700 half-grams sold: 196 left on hand, then 896 arrive at $2200/lb
    const second = applyReceipt(first, 196, 896, lot2).after!
    expect(second.units).toBe(1092)
    // (196 * 1800/896 + 2200) per lb weights: value = 196/896*1800 + 2200 = 393.75 + 2200 = 2593.75
    expect(second.value_micro).toBe(259_375_000_000)
    expect(costOfUnits(first, 700)).toBe(Math.round((700 / 896) * 1800 * 100_000_000))
  })
  it("a receipt without a cost leaves the average alone and the costed units are not diluted", () => {
    const first = applyReceipt(null, 0, 896, lot1).after
    const e = applyReceipt(first, 896, 448, null)
    expect(e.after).toBe(first)
    expect(e.total_micro).toBe(0)
  })
  it("stock that arrived without cost is not averaged into the first costed lot", () => {
    const e = applyReceipt(null, 500, 896, lot1)
    expect(costOfUnits(e.after, 896)).toBe(lot1)
  })
  it("pack pool example: 10 at $4, then 10 more at $6 with 4 left", () => {
    const first = applyReceipt(null, 0, 10, 10 * 400_000_000).after
    const second = applyReceipt(first, 4, 10, 10 * 600_000_000).after!
    // 4 * $4 + 10 * $6 = $76 over 14 units
    expect(second).toEqual({ value_micro: 7_600_000_000, units: 14 })
    expect(unitMicro(second)).toBe(542_857_143)
  })
  it("no average means unknown, not zero", () => {
    expect(costOfUnits(null, 5)).toBeNull()
    expect(costOfUnits({ value_micro: 0, units: 0 }, 5)).toBeNull()
  })
})

describe("undo", () => {
  it("restores the previous average when the receipt is the newest", () => {
    const first = applyReceipt(null, 0, 10, 4_000_000_000)
    const second = applyReceipt(first.after, 10, 10, 6_000_000_000)
    const undo = planReceiptUndo({ id: "r2", before: second.before, after: second.after }, "r2")
    expect(undo).toEqual({ ok: true, restore: first.after })
  })
  it("a first receipt undone restores 'unknown'", () => {
    const first = applyReceipt(null, 0, 10, 4_000_000_000)
    expect(planReceiptUndo({ id: "r1", before: first.before, after: first.after }, "r1")).toEqual({ ok: true, restore: null })
  })
  it("is refused when a later receipt was averaged on top", () => {
    const r = planReceiptUndo({ id: "r1", before: null, after: { value_micro: 1, units: 1 } }, "r2")
    expect(r.ok).toBe(false)
  })
})
