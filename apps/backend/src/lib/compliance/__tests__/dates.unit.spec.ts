import {
  ComplianceDateInput,
  daysUntil,
  reminderRows,
  statusOf,
  summarizeDates,
  type ComplianceRow,
} from "../dates"

const row = (over: Partial<ComplianceRow> = {}): ComplianceRow => ({
  id: "cd_1",
  kind: "sales_tax_filing",
  title: "Quarterly sales tax return",
  due_date: "2026-11-01",
  notes: null,
  done: false,
  ...over,
})

describe("compliance dates", () => {
  it("counts calendar days across a month end", () => {
    expect(daysUntil("2026-11-01", "2026-10-30")).toBe(2)
    expect(daysUntil("2026-10-30", "2026-11-01")).toBe(-2)
    expect(daysUntil("2026-10-30", "2026-10-30")).toBe(0)
  })

  it("is overdue only after the due date, due soon inside the lead time", () => {
    expect(statusOf(row(), "2026-11-02")).toBe("overdue")
    expect(statusOf(row(), "2026-11-01")).toBe("due_soon")
    expect(statusOf(row(), "2026-10-18")).toBe("due_soon") // 14 days for a tax filing
    expect(statusOf(row(), "2026-10-17")).toBe("upcoming")
  })

  it("gives a licence a longer lead time than a tax filing", () => {
    const licence = row({ kind: "licence_expiry", due_date: "2026-12-15" })
    expect(statusOf(licence, "2026-10-18")).toBe("due_soon") // 58 days
    expect(statusOf(row({ due_date: "2026-12-15" }), "2026-10-18")).toBe("upcoming")
  })

  it("a done date is never overdue or reminded", () => {
    const done = row({ done: true, due_date: "2026-01-01" })
    expect(statusOf(done, "2026-10-18")).toBe("done")
    expect(reminderRows([done], "2026-10-18")).toEqual([])
  })

  it("lists overdue first, then soonest, and counts each status", () => {
    const rows = [
      row({ id: "a", due_date: "2026-10-25" }),
      row({ id: "b", due_date: "2026-10-01" }),
      row({ id: "c", due_date: "2027-03-01" }),
      row({ id: "d", done: true }),
    ]
    const s = summarizeDates(rows, "2026-10-18")
    expect(s.counts).toEqual({ overdue: 1, due_soon: 1, upcoming: 1, done: 1 })
    expect(reminderRows(rows, "2026-10-18").map((r) => r.id)).toEqual(["b", "a"])
  })

  it("validates input: real dates, bounded text, known kinds", () => {
    const ok = { kind: "licence_renewal", title: "Licence renewal", due_date: "2027-01-31" }
    expect(ComplianceDateInput.safeParse(ok).success).toBe(true)
    expect(ComplianceDateInput.safeParse({ ...ok, due_date: "2027-02-30" }).success).toBe(false)
    expect(ComplianceDateInput.safeParse({ ...ok, due_date: "01/31/2027" }).success).toBe(false)
    expect(ComplianceDateInput.safeParse({ ...ok, kind: "nope" }).success).toBe(false)
    expect(ComplianceDateInput.safeParse({ ...ok, title: "  " }).success).toBe(false)
    expect(ComplianceDateInput.safeParse({ ...ok, notes: "x".repeat(1001) }).success).toBe(false)
    expect(ComplianceDateInput.safeParse({ ...ok, extra: 1 }).success).toBe(false)
  })
})
