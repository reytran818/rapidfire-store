import { filterAwaiting, MAX_AWAITING_ROWS } from "../cashapp-filter"

const rows = [
  { display_id: 1001, reference: "RF-7K2Q", amount: "45.00", customer_reported_name: "Sam", customer_reported_at: "2026-10-01T00:00:00Z" },
  { display_id: 1002, reference: "RF-9XMD", amount: "12.50", customer_reported_name: null, customer_reported_at: null },
]

describe("Cash App awaiting filter", () => {
  it("no filter returns everything", () => {
    expect(filterAwaiting(rows, {})).toHaveLength(2)
  })
  it("matches reference, order number (with #), amount and reported name, case-insensitively", () => {
    expect(filterAwaiting(rows, { q: "rf-9x" }).map((r) => r.display_id)).toEqual([1002])
    expect(filterAwaiting(rows, { q: "#1001" }).map((r) => r.display_id)).toEqual([1001])
    expect(filterAwaiting(rows, { q: "$12.50" }).map((r) => r.display_id)).toEqual([1002])
    expect(filterAwaiting(rows, { q: "SAM" }).map((r) => r.display_id)).toEqual([1001])
    expect(filterAwaiting(rows, { q: "zzz" })).toEqual([])
  })
  it("says-paid keeps only reported orders and combines with search", () => {
    expect(filterAwaiting(rows, { saysPaid: true }).map((r) => r.display_id)).toEqual([1001])
    expect(filterAwaiting(rows, { saysPaid: true, q: "1002" })).toEqual([])
  })
  it("has a bounded cap", () => {
    expect(MAX_AWAITING_ROWS).toBe(5000)
  })
})
