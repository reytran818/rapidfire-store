import { loadStageInputs, stagesOf, summarizeStages, type StageInput } from "../order-stages"

const NOW = new Date("2026-10-19T12:00:00Z")
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString()
const pay = (provider_id: string, extra: Record<string, unknown> = {}) => ({ provider_id, amount: 20, captured_at: null, canceled_at: null, ...extra })
const order = (id: string, over: Partial<StageInput> = {}): StageInput => ({
  id,
  number: id,
  created_at: hoursAgo(10),
  paid_at: null,
  oldest_unshipped_at: null,
  unfulfilled_units: 2,
  total: 20,
  payments: [],
  ...over,
})
const stageOf = (o: StageInput) => stagesOf(o).map((s) => s.stage)

describe("order stages", () => {
  it("puts an uncaptured payment in exactly one payment stage, by provider", () => {
    expect(stageOf(order("a", { payments: [pay("pp_cashapp_default")] }))).toEqual(["unpaid_cash_app"])
    expect(stageOf(order("b", { payments: [pay("pp_crypto_default")] }))).toEqual(["crypto_awaiting_capture"])
    expect(stageOf(order("c", { payments: [pay("pp_octopay_native")] }))).toEqual(["payment_awaiting_capture"])
  })

  it("a captured order with units left is paid not fulfilled; one with an open fulfillment is also fulfilled not shipped", () => {
    const paid = [pay("pp_cashapp_default", { captured_at: hoursAgo(5) })]
    expect(stageOf(order("a", { payments: paid, paid_at: hoursAgo(5) }))).toEqual(["paid_not_fulfilled"])
    expect(stageOf(order("b", { payments: paid, unfulfilled_units: 0, oldest_unshipped_at: hoursAgo(3) }))).toEqual(["fulfilled_not_shipped"])
    expect(stageOf(order("c", { payments: paid, unfulfilled_units: 1, oldest_unshipped_at: hoursAgo(3) }))).toEqual(["paid_not_fulfilled", "fulfilled_not_shipped"])
  })

  it("an order with no payment, or only a canceled one, is in payment_missing (open, unpaid, nothing live to capture)", () => {
    expect(stageOf(order("a"))).toEqual(["payment_missing"])
    expect(stageOf(order("b", { payments: [pay("pp_cashapp_default", { canceled_at: hoursAgo(1) })] }))).toEqual(["payment_missing"])
    expect(summarizeStages([order("b", { payments: [pay("pp_cashapp_default", { canceled_at: hoursAgo(1) })] })], NOW).find((s) => s.stage === "payment_missing")?.count).toBe(1)
  })

  it("a free order counts as paid", () => {
    expect(stageOf(order("a", { total: 0 }))).toEqual(["paid_not_fulfilled"])
  })

  it("a live uncaptured payment keeps the order out of the paid stages even when another payment is captured", () => {
    const o = order("a", { payments: [pay("pp_octopay_native", { captured_at: hoursAgo(2) }), pay("pp_cashapp_default")] })
    expect(stageOf(o)).toEqual(["unpaid_cash_app"])
  })

  it("counts, oldest age and the older_than_hours filter", () => {
    const orders = [
      order("new", { created_at: hoursAgo(2), payments: [pay("pp_cashapp_default")] }),
      order("old", { created_at: hoursAgo(50), payments: [pay("pp_cashapp_default")] }),
      order("mid", { created_at: hoursAgo(30), payments: [pay("pp_cashapp_default")] }),
    ]
    const all = summarizeStages(orders, NOW).find((s) => s.stage === "unpaid_cash_app")!
    expect(all).toMatchObject({ count: 3, oldest_age_hours: 50, oldest_order_id: "old" })
    expect(all.orders.map((o) => o.id)).toEqual(["old", "mid", "new"])
    const late = summarizeStages(orders, NOW, 24).find((s) => s.stage === "unpaid_cash_app")!
    expect(late.count).toBe(2)
    expect(late.orders.map((o) => o.id)).toEqual(["old", "mid"])
    const empty = summarizeStages(orders, NOW).find((s) => s.stage === "paid_not_fulfilled")!
    expect(empty).toMatchObject({ count: 0, oldest_age_hours: null, oldest_order_id: null })
  })

  it("ages a paid order from its capture, a shipment wait from its fulfillment", () => {
    const o = order("a", { created_at: hoursAgo(100), paid_at: hoursAgo(10), payments: [pay("x", { captured_at: hoursAgo(10) })] })
    expect(summarizeStages([o], NOW).find((s) => s.stage === "paid_not_fulfilled")!.oldest_age_hours).toBe(10)
  })

  it("exposes only ids, numbers and ages", () => {
    const s = summarizeStages([order("a", { payments: [pay("pp_cashapp_default")] })], NOW)
    expect(JSON.stringify(s)).not.toMatch(/email|address|name"/)
  })
})

describe("imported-order rule in SQL", () => {
  it("matches isImportedFacts: legacy_order_id must be a non-empty string", async () => {
    let sql = ""
    await loadStageInputs({ raw: async (q: string) => ((sql = q), { rows: [] }) } as never)
    expect(sql).toContain("jsonb_typeof(o.metadata -> 'legacy_order_id') = 'string'")
    expect(sql).toContain("btrim(o.metadata ->> 'legacy_order_id') <> ''")
  })
})
