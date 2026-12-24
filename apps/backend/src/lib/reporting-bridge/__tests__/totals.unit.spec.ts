import { GET } from "../../../api/admin/reporting-bridge/totals/route"
import { cachedOrderFacts, clearFactsCache } from "../../reports/facts"
import { summarize } from "../../reports/summarize"
import { NO_MONEY_DETAIL, type OrderFact } from "../../reports/types"
import { bridgeIdentity, parsePeriod, totalsFor } from "../totals"

const period = { start: "2026-10-10T07:00:00.000Z", end: "2026-10-11T07:00:00.000Z" }
const fact = (over: Partial<OrderFact> = {}): OrderFact => ({
  id: "order_test", number: "1", placed_at: "2026-10-10T20:00:00.000Z", day: "2026-10-10",
  status: "pending", paid: true, total_cents: 1001, refunded_cents: 0, ...NO_MONEY_DETAIL, method: "cash_app",
  buyer_key: null, legacy: false, tester: false, first_order: false, ...over,
})
const facts = [
  fact({ refunded_cents: 101 }), fact({ legacy: true, total_cents: 2002 }),
  fact({ status: "canceled" }), fact({ status: "draft" }), fact({ tester: true }),
  fact({ paid: false, method: "cash_app" }), fact({ placed_at: period.end, day: "2026-10-11" }),
  fact({ placed_at: "2026-10-10T06:59:59.999Z", day: "2026-10-09" }),
]

it("returns only the identity contract on a bare call without loading facts", async () => {
  expect(bridgeIdentity()).toEqual({ bridge: { name: "reporting-bridge-totals", contract: 1, medusa_version: require("@medusajs/medusa/package.json").version } })
  const json = jest.fn()
  await GET({ query: {}, scope: { resolve: () => { throw new Error("No facts on discovery") } } } as never, { json } as never)
  expect(json).toHaveBeenCalledWith(bridgeIdentity())
})

it("counts paid, non-canceled, non-draft, non-tester sales including imports with integer cents", () => {
  const result = totalsFor(facts, period)
  expect(result).toEqual({ source: "rapidfire-medusa", timezone: "America/Los_Angeles", period, currency: "USD", orders: 2, gross: "30.03", refunds: "1.01", net: "29.02" })
  expect(Object.keys(result).sort()).toEqual(["source", "timezone", "period", "currency", "orders", "gross", "refunds", "net"].sort())
  expect(Object.keys(result.period).sort()).toEqual(["end", "start"])
  expect(totalsFor([fact({ total_cents: 3, refunded_cents: 1 })], period)).toMatchObject({ gross: "0.03", refunds: "0.01", net: "0.02" })
  expect(totalsFor([fact({ placed_at: period.start, total_cents: 100, refunded_cents: 200 })], period)).toMatchObject({ orders: 1, gross: "1.00", refunds: "1.00", net: "0.00" })
  expect(totalsFor([], period)).toMatchObject({ orders: 0, gross: "0.00", refunds: "0.00", net: "0.00" })
})

it("reconciles exactly to the sales report for the same Los Angeles placement day", () => {
  const report = summarize(facts, { from: "2026-10-10", to: "2026-10-10", include_legacy: true, exclude_testers: true })
  const totals = totalsFor(facts, period)
  expect([totals.orders, totals.gross, totals.refunds, totals.net]).toEqual([
    report.counted.orders, (report.counted.gross_cents / 100).toFixed(2), (report.counted.refunded_cents / 100).toFixed(2), (report.counted.revenue_cents / 100).toFixed(2),
  ])
})

it.each([
  { start: period.start }, { end: period.end }, { ...period, start: period.end },
  { ...period, start: "2026-10-12T00:00:00Z" }, { ...period, start: "nope" },
  { ...period, start: [period.start] }, { ...period, start: "2026-02-30T00:00:00Z" },
  { ...period, start: "2026-10-10" }, { ...period, start: "2026-10-10T00:00:00" },
  { start: "2020-01-01T00:00:00Z", end: period.end }, { unexpected: "value" },
])("rejects invalid periods with a plain 400 message: %j", (query) => {
  expect(() => parsePeriod(query)).toThrow()
  try { parsePeriod(query) } catch (error) { expect(error).toMatchObject({ type: "invalid_data", message: expect.any(String) }) }
})

it("accepts 400 days and normalizes ISO offsets", () => {
  expect(parsePeriod({ start: "2025-01-01T00:00:00Z", end: "2026-02-05T00:00:00Z" })).toEqual({ start: "2025-01-01T00:00:00.000Z", end: "2026-02-05T00:00:00.000Z" })
  expect(parsePeriod({ start: "2026-10-10T00:00:00-07:00", end: period.end })).toEqual(period)
})

it("uses the report facts loader, its original totals and staff tester exclusions in the route", async () => {
  clearFactsCache()
  const raw = jest.fn(async () => ({ rows: [
    { id: "paid", created_at: "2026-10-10T20:00:00Z", status: "pending", total: "10.01", refunded: "1.01", collection_paid: true },
    { id: "unpaid", created_at: "2026-10-10T20:00:00Z", status: "pending", total: "100", collection_paid: false, provider_id: "pp_cashapp_default", legacy: false, legacy_status: "completed", legacy_method: "cards", legacy_refunded_at: "2026-10-10T21:00:00Z" },
    { id: "tester", customer_id: "cus_test", created_at: "2026-10-10T20:00:00Z", status: "pending", total: "100", collection_paid: true },
    { id: "legacy", created_at: "2026-10-10T20:00:00Z", status: "completed", total: "20.02", legacy: true, legacy_status: "completed" },
  ] }))
  const scope = { resolve: (key: string) => {
    if (key === "__pg_connection__") return { raw }
    if (key === "staff") return { listStaffFlags: async () => [{ target_type: "customer", target_id: "cus_test" }] }
    if (key === "loyalty") return { listLoyaltyAccounts: async () => [] }
    throw new Error("Unexpected dependency")
  } }
  const json = jest.fn()
  await GET({ query: period, scope } as never, { json } as never)
  const report = summarize(await cachedOrderFacts(scope as never), { from: "2026-10-10", to: "2026-10-10", include_legacy: true, exclude_testers: true })
  expect(json.mock.calls[0][0]).toEqual({ source: "rapidfire-medusa", timezone: "America/Los_Angeles", period, currency: "USD", orders: report.counted.orders, gross: (report.counted.gross_cents / 100).toFixed(2), refunds: (report.counted.refunded_cents / 100).toFixed(2), net: (report.counted.revenue_cents / 100).toFixed(2) })
  expect(json.mock.calls[0][0]).toMatchObject({ orders: 2, gross: "30.03", refunds: "1.01", net: "29.02" })
  expect(raw).toHaveBeenCalledTimes(1)
  clearFactsCache()
})
