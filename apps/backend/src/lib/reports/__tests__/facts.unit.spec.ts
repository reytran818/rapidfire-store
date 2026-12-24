import { FACTS_SQL, loadOrderFacts } from "../facts"
import { buildPaymentRows } from "../payments"
import { summarize } from "../summarize"

it.each(["pp_cashapp_default", "pp_crypto_default", "pp_octopay_native", "pp_system_default", null])(
  "requires verified import provenance for legacy payment status with provider %s",
  async (providerId) => {
    const rows = [false, undefined, null, "true", true].map((legacy, index) => ({
      id: `order_fixture_${index}`, display_id: index, customer_id: "cus_fixture",
      created_at: `2026-10-10T${10 + index}:00:00Z`, status: "pending",
      total: "10.01", refunded: "0", collection_paid: false,
      provider_id: providerId, legacy, legacy_status: "completed",
      legacy_method: "cards", legacy_refunded_at: "2026-10-10T20:00:00Z",
    }))
    const facts = await loadOrderFacts({ raw: jest.fn(async () => ({ rows })) } as never)
    expect(facts.map((fact) => fact.paid)).toEqual([false, false, false, false, true])
    expect(facts.map((fact) => fact.refunded_cents)).toEqual([0, 0, 0, 0, 1001])
    expect(facts.map((fact) => fact.first_order)).toEqual([false, false, false, false, true])
    const report = summarize(facts, { from: "2026-10-10", to: "2026-10-10", include_legacy: true, exclude_testers: true })
    expect(report.counted).toMatchObject({ orders: 1, gross_cents: 1001, refunded_cents: 1001, revenue_cents: 0 })
    expect(report.unpaid).toMatchObject({ orders: 4, cents: 4004 })
  }
)

it.each([false, true])("keeps completed payment collections paid independently of legacy provenance: %s", async (legacy) => {
  const facts = await loadOrderFacts({ raw: jest.fn(async () => ({ rows: [{
    id: "order_fixture", created_at: "2026-10-10T20:00:00Z", status: "pending",
    total: "10.01", collection_paid: true, legacy, legacy_status: "pending",
  }] })) } as never)
  expect(facts[0].paid).toBe(true)
})

describe("order facts: captures, refunds and the money split", () => {
  const load = async (row: Record<string, unknown>) =>
    (await loadOrderFacts({ raw: jest.fn(async () => ({ rows: [{ id: "order_x", created_at: "2026-10-30T20:00:00Z", status: "pending", total: "100.00", collection_paid: true, legacy: false, ...row }] })) } as never))[0]

  it("books each capture and refund on its own Los Angeles day (month end, daylight saving)", async () => {
    const f = await load({
      captures: [{ at: "2026-11-01T06:30:00Z", amount: "60.00" }, { at: "2026-11-02T18:00:00Z", amount: 40 }],
      refunds: [{ at: "2026-11-05T03:00:00Z", amount: 10 }],
      refunded: "10.00",
    })
    expect(f.captures.map((e) => [e.day, e.cents])).toEqual([["2026-10-31", 6000], ["2026-11-02", 4000]])
    expect(f.refunds.map((e) => [e.day, e.cents])).toEqual([["2026-11-04", 1000]])
    expect(f.captured_at).toBe("2026-11-02T18:00:00.000Z")
    expect(f.refunded_at).toBe("2026-11-05T03:00:00.000Z")
    expect(f.refund_state).toBe("partial")
    expect(f.refund_unknown).toBe(false)
  })

  it("converts dollars of the money split to cents; the fee and discount are positive cents", async () => {
    const f = await load({ items: "90.00", shipping: "12.99", tax: "1.50", store_credit: "5.00", pm_discount: "0", pm_fee: "-4.50" })
    expect(f).toMatchObject({ items_cents: 9000, shipping_cents: 1299, tax_cents: 150, store_credit_cents: 500, pm_discount_cents: 0, pm_fee_cents: 450 })
  })

  it("an imported order with a refund amount uses it; without one it is flagged unknown and keeps today's whole-total", async () => {
    const known = await load({ legacy: true, legacy_status: "completed", legacy_refunded_at: "2026-10-20T10:00:00Z", legacy_refund_cents: "2500" })
    expect(known).toMatchObject({ refunded_cents: 2500, refund_unknown: false, refund_state: "partial" })
    expect(known.refunds).toEqual([{ at: "2026-10-20T10:00:00.000Z", day: "2026-10-20", cents: 2500 }])
    const unknown = await load({ legacy: true, legacy_status: "completed", legacy_refunded_at: "2026-10-20T10:00:00Z" })
    expect(unknown).toMatchObject({ refunded_cents: 10_000, refund_unknown: true, refund_state: "full" })
    const byStatus = await load({ legacy: true, legacy_status: "partially_refunded" })
    expect(byStatus.refund_unknown).toBe(true)
  })

  it("an imported order is captured when the old app says it was paid; buyer-written legacy keys on a native order change nothing", async () => {
    const imported = await load({ legacy: true, legacy_status: "completed", legacy_paid_at: "2026-10-30T20:00:00Z", captures: [{ at: "2026-11-20T00:00:00Z", amount: 100 }] })
    expect(imported.captures).toEqual([{ at: "2026-10-30T20:00:00.000Z", day: "2026-10-30", cents: 10_000 }])
    const native = await load({ legacy: false, legacy_status: "completed", legacy_paid_at: "2020-01-01T00:00:00Z", legacy_refund_cents: "5", legacy_refunded_at: "2026-10-20T10:00:00Z", captures: [] })
    expect(native.captures).toEqual([])
    expect(native.refunded_cents).toBe(0)
    expect(native.refund_unknown).toBe(false)
  })
})

describe("order facts SQL: new columns", () => {
  it("reads capture and refund times and the split without a bare question mark or a backtick", () => {
    expect(FACTS_SQL).not.toMatch(/\?/)
    expect(FACTS_SQL).not.toMatch(/`/)
    for (const col of ["captures", "refunds", "items", "shipping", "tax", "store_credit", "pm_discount", "pm_fee", "legacy_refund_cents", "legacy_paid_at"]) {
      expect(FACTS_SQL).toMatch(new RegExp(`as ${col}\\b`))
    }
    expect(FACTS_SQL).toMatch(/c\.created_at/)
    expect(FACTS_SQL).toMatch(/r\.created_at/)
    expect(FACTS_SQL).toMatch(/'payment_method_fee'/)
  })
})

// Finding 1 (review): the importer writes a real refund row for a refunded order without an amount (the whole
// total) and for any positive amount; a zero amount is "no amount" to it. Imported refunds must be read the same way.
describe("imported refunds read the importer's refund rows as well as the metadata", () => {
  const load = async (row: Record<string, unknown>) =>
    (await loadOrderFacts({ raw: jest.fn(async () => ({ rows: [{ id: "order_r", created_at: "2026-10-30T20:00:00Z", status: "refunded", total: "100.00", collection_paid: true, legacy: true, ...row }] })) } as never))[0]

  it("a refunded import with no amount and no time is refunded in full, from the refund row the importer wrote", async () => {
    const f = await load({ legacy_status: "refunded", refunded: "100.00" })
    expect(f).toMatchObject({ refunded_cents: 10_000, refund_state: "full", refund_unknown: true })
    expect(f.refunds).toEqual([{ at: "2026-10-30T20:00:00.000Z", day: "2026-10-30", cents: 10_000 }])
  })

  it("a zero amount is no amount: the refunded import is refunded in full, as the importer refunded it", async () => {
    const f = await load({ legacy_status: "refunded", legacy_refund_cents: "0", refunded: "100.00" })
    expect(f).toMatchObject({ refunded_cents: 10_000, refund_state: "full" })
  })

  it("a partially refunded import with no amount and no time stays unknown, at what was actually refunded", async () => {
    const f = await load({ legacy_status: "partially_refunded", refunded: "0" })
    expect(f).toMatchObject({ refunded_cents: 0, refund_unknown: true, refund_state: "partial" })
  })

  it("a refund made in the admin after the import counts on an imported order that the record does not flag", async () => {
    const f = await load({ legacy_status: "completed", refunded: "25.00", refunds: [{ at: "2026-11-20T10:00:00Z", amount: "25.00" }] })
    expect(f).toMatchObject({ refunded_cents: 2_500, refund_unknown: false, refund_state: "partial" })
    expect(f.refunds.map((e) => e.cents)).toEqual([2_500])
  })

  it("an unknown refund is counted as unknown by the summary even when nothing is refunded in the money", () => {
    const facts = [{
      id: "order_u", number: "9", placed_at: "2026-10-30T20:00:00.000Z", day: "2026-10-30", status: "completed",
      paid: true, total_cents: 10_000, refunded_cents: 0, refund_unknown: true, refund_state: "partial",
      items_cents: 0, shipping_cents: 0, tax_cents: 0, store_credit_cents: 0, pm_discount_cents: 0, pm_fee_cents: 0,
      captures: [], refunds: [], captured_at: null, refunded_at: null, method: "cash_app", buyer_key: "e:x@example.com",
      legacy: true, tester: false, first_order: true,
    }] as never
    const report = summarize(facts, { from: "2026-10-30", to: "2026-10-30", include_legacy: true, exclude_testers: true, basis: "placed" })
    expect(report.refunds).toMatchObject({ unknown_orders: 1 })
  })
})

// Review finding 1: a flagged import (refund amount on the old record) that also has a refund the shop made later must
// book each refund on its own day. One lumped event misdated the staff refund to the old refund's day.
// Review finding 2: a partial import with a refund time and no amount is refunded in full; it must not be labelled partial.
describe("flagged imports: each refund on its own day, and an honest label", () => {
  const load = async (row: Record<string, unknown>) =>
    (await loadOrderFacts({ raw: jest.fn(async () => ({ rows: [{ id: "order_f", created_at: "2026-10-01T20:00:00Z", status: "refunded", total: "100.00", collection_paid: true, legacy: true, ...row }] })) } as never))[0]

  it("books the old record's refund on its record day and a later staff refund on its own day", async () => {
    const f = await load({
      legacy_status: "partially_refunded",
      legacy_refunded_at: "2026-10-20T10:00:00Z",
      legacy_refund_cents: "2500",
      refunded: "35.00",
      refunds: [{ at: "2026-10-20T10:00:00Z", amount: "25.00", by: "convex-import" }, { at: "2026-11-20T10:00:00Z", amount: "10.00" }],
    })
    expect(f.refunds).toEqual([
      { at: "2026-10-20T10:00:00.000Z", day: "2026-10-20", cents: 2500 },
      { at: "2026-11-20T10:00:00.000Z", day: "2026-11-20", cents: 1000 },
    ])
    expect(f).toMatchObject({ refunded_cents: 3500, refunded_at: "2026-11-20T10:00:00.000Z", refund_unknown: false, refund_state: "partial" })
    const november = summarize([f], { from: "2026-11-01", to: "2026-11-30", include_legacy: true, exclude_testers: true, basis: "cash" })
    expect(november.counted.refunded_cents).toBe(1000)
    const october = summarize([f], { from: "2026-10-01", to: "2026-10-31", include_legacy: true, exclude_testers: true, basis: "cash" })
    expect(october.counted.refunded_cents).toBe(2500)
  })

  it("a flagged import with no amount and no time books a later staff refund on its own day", async () => {
    const f = await load({
      legacy_status: "partially_refunded",
      refunded: "10.00",
      refunds: [{ at: "2026-11-20T10:00:00Z", amount: "10.00" }],
    })
    expect(f.refunds).toEqual([{ at: "2026-11-20T10:00:00.000Z", day: "2026-11-20", cents: 1000 }])
    const november = summarize([f], { from: "2026-11-01", to: "2026-11-30", include_legacy: true, exclude_testers: true, basis: "cash" })
    expect(november.counted.refunded_cents).toBe(1000)
  })

  it("the importer's own refund row is booked on the paid date, a staff row on its own day", async () => {
    const f = await load({
      created_at: "2026-09-05T20:00:00Z",
      legacy_status: "refunded",
      legacy_paid_at: "2026-09-06T10:00:00Z",
      refunded: "100.00",
      refunds: [
        { at: "2026-10-18T09:00:00Z", amount: "90.00", by: "convex-import" },
        { at: "2026-11-20T10:00:00Z", amount: "10.00", by: "user_1" },
      ],
    })
    expect(f.refunds).toEqual([
      { at: "2026-09-06T10:00:00.000Z", day: "2026-09-06", cents: 9000 },
      { at: "2026-11-20T10:00:00.000Z", day: "2026-11-20", cents: 1000 },
    ])
  })

  it("a lone importer row with no amount and no time is booked on the paid date, else the placement day, never the import day", async () => {
    const row = [{ at: "2026-10-18T09:00:00Z", amount: "100.00", by: "convex-import" }]
    const paid = await load({ created_at: "2026-09-05T20:00:00Z", legacy_status: "refunded", legacy_paid_at: "2026-09-06T10:00:00Z", refunded: "100.00", refunds: row })
    expect(paid.refunds.map((e) => e.day)).toEqual(["2026-09-06"])
    const unpaid = await load({ created_at: "2026-09-05T20:00:00Z", legacy_status: "refunded", refunded: "100.00", refunds: row })
    expect(unpaid.refunds.map((e) => e.day)).toEqual(["2026-09-05"])
  })

  it("a partially refunded import with a refund time and no amount is refunded in full, not labelled partial", async () => {
    const f = await load({ legacy_status: "partially_refunded", legacy_refunded_at: "2026-10-20T10:00:00Z", refunded: "0" })
    expect(f).toMatchObject({ refunded_cents: 10_000, refund_unknown: true, refund_state: "full" })
  })
})


it.each([true, false])("keeps staff refunds and the imported record with replay row present: %s", async (hasReplay) => {
  const facts = await loadOrderFacts({ raw: async () => ({ rows: [{
    id: "order_periods", display_id: 1, created_at: "2026-09-01T20:00:00Z", status: "completed",
    total: 100, refunded: hasReplay ? 40 : 20, collection_paid: true, legacy: true, legacy_status: "completed",
    legacy_refund_cents: "2000", legacy_refunded_at: "2026-09-10T20:00:00Z",
    refunds: [
      ...(hasReplay ? [{ at: "2026-10-01T20:00:00Z", amount: 20, by: "convex-import" }] : []),
      { at: "2026-10-15T20:00:00Z", amount: 10, by: "staff_example" },
      { at: "2026-11-15T20:00:00Z", amount: 10, by: "staff_example" },
    ],
  }] }) } as never)
  expect(facts[0].refunded_cents).toBe(4000)
  expect(facts[0].refunds.map((e) => [e.day, e.cents])).toEqual([
    ["2026-09-10", 2000], ["2026-10-15", 1000], ["2026-11-15", 1000],
  ])
  for (const month of ["10", "11"]) {
    const params = { from: `2026-${month}-01`, to: `2026-${month}-30`, basis: "cash" as const, include_legacy: true, exclude_testers: true }
    expect(summarize(facts, params).counted.refunded_cents).toBe(1000)
    const rows = buildPaymentRows([{ order_id: "order_periods", payment_id: "payment_example", captures: [], refunds: [] }], facts, params)
    expect(rows.filter((r) => r.row_type === "refund").map((r) => r.refund_cents)).toEqual([1000])
  }
})

it("books an undated imported refund on placement when the database returns a Date", async () => {
  const facts = await loadOrderFacts({ raw: async () => ({ rows: [{
    id: "order_undated", display_id: 1, created_at: new Date("2026-09-01T20:00:00Z"), status: "completed",
    total: 100, refunded: 100, collection_paid: true, legacy: true, legacy_status: "refunded",
    refunds: [{ at: "2026-11-15T20:00:00Z", amount: 100, by: "convex-import" }],
  }] }) } as never)
  expect(facts[0].refunds).toEqual([
    { at: "2026-09-01T20:00:00.000Z", day: "2026-09-01", cents: 10000 },
  ])
  const params = { from: "2026-09-01", to: "2026-09-30", basis: "cash" as const, include_legacy: true, exclude_testers: true }
  expect(summarize(facts, params).counted.refunded_cents).toBe(10000)
  const rows = buildPaymentRows([{ order_id: "order_undated", payment_id: "payment_example", captures: [], refunds: [] }], facts, params)
  expect(rows.filter((r) => r.row_type === "refund").map((r) => [r.booking_day, r.refund_cents])).toEqual([["2026-09-01", 10000]])
})
