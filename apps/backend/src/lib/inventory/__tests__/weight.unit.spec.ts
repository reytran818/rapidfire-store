import { FakeLedger, KEY } from "./fake-store"
import { reconcileLevel } from "../ledger"
import { formatStock, halfGrams, weightSize, planPoolConversion } from "../weight"

describe("half-gram inventory", () => {
  it.each([["1 g", 2], ["1/8 oz", 7], ["0.25oz", 14], ["0.5 oz", 28], ["1oz", 56], ["2 lb", 1792], ["448 g", 896], ["16 oz", 896], ["+3.5g", 7]])("converts %s exactly", (value, expected) => {
    expect(halfGrams(value)).toBe(expected)
  })
  it.each(["0.1g", "0.3333333333333333 oz", "1/3 oz", "1 lb extra", "-1g", "NaN", "999999999999999999999g"])('refuses "%s"', (value) => {
    expect(() => halfGrams(value)).toThrow()
  })
  it("refuses customer pound sizes and non-half-gram sizes", () => {
    expect(weightSize("1g")).toBe(2)
    expect(weightSize("1/8 oz")).toBe(7)
    expect(weightSize("3 units")).toBeNull()
    expect(() => weightSize("1 lb")).toThrow(/receiving/)
    expect(() => weightSize("0.1g")).toThrow(/half-gram/)
  })
  it("scales reservations and preserves sellable counts, including reserved stock", () => {
    const plan = planPoolConversion({ stock_unit: null, stocked: 19, reserved: 3, reservations: [1, 2], sizes: [{ title: "0.125oz", required: 1 }, { title: "0.25oz", required: 2 }, { title: "0.5oz", required: 4 }, { title: "1oz", required: 8 }] })!
    expect(plan.factor).toBe(7)
    expect(plan.stocked).toBe(133)
    expect(plan.reserved).toBe(21)
    expect(plan.reservations).toEqual([7, 14])
    expect(plan.sellable_before).toEqual([16, 8, 4, 2])
    expect(plan.sellable_after).toEqual(plan.sellable_before)
  })
  it("is idempotent and leaves pack pools alone", () => {
    expect(planPoolConversion({ stock_unit: "half_gram", stocked: 896, reserved: 0, reservations: [], sizes: [{ title: "1oz", required: 56 }] })).toBeNull()
    expect(planPoolConversion({ stocked: 10, reserved: 0, reservations: [], sizes: [{ title: "1 unit", required: 1 }, { title: "3 units", required: 3 }] })).toBeNull()
  })
  it("refuses inconsistent legacy links rather than changing sellability", () => {
    expect(() => planPoolConversion({ stocked: 10, reserved: 0, reservations: [], sizes: [{ title: "3.5g", required: 1 }, { title: "7g", required: 3 }] })).toThrow(/inconsistent/)
  })
  it("displays grams and pounds without exposing half-gram counts", () => {
    expect(formatStock(7, "half_gram")).toBe("3.5 g")
    expect(formatStock(896, "half_gram")).toBe("448 g (1 lb)")
    expect(formatStock(10)).toBe("10")
  })
})

describe("removal ledger attribution", () => {
  it("keeps removal reason, actor and note on an append-only movement", async () => {
    const ledger = new FakeLedger()
    ledger.setLevel(KEY, { stocked: 1792, reserved: 896 })
    await reconcileLevel(ledger.store, KEY)
    ledger.setLevel(KEY, { stocked: 896, reserved: 896 })
    const rows = await reconcileLevel(ledger.store, KEY, { reason: "stock_removed", actor_id: "staff", note: "Supplier adjustment", metadata: { removal_reason: "returned_to_supplier", stock_unit: "half_gram" } })
    expect(rows[0]).toMatchObject({ reason: "stock_removed", actor_id: "staff", metadata: { removal_reason: "returned_to_supplier" }, stocked_before: 1792, stocked_after: 896, reserved_after: 896 })
    expect(await reconcileLevel(ledger.store, KEY)).toEqual([])
  })
})

it("records a unit conversion even when the pool is empty", async () => {
  const ledger = new FakeLedger()
  ledger.setLevel(KEY, { stocked: 0, reserved: 0 })
  await reconcileLevel(ledger.store, KEY)
  const rows = await reconcileLevel(ledger.store, KEY, { reason: "unit_conversion", metadata: { stock_unit: "half_gram", conversion_factor: 7 } })
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ reason: "unit_conversion", stocked_before: 0, stocked_after: 0 })
})
