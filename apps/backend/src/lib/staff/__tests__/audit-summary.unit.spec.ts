import { amountFromBody, amountFromPath, capChanges, describe as describeEntry, summarizeBody } from "../audit-summary"

describe("buying-list CSV POST is audited with field names only", () => {
  it("is not in the gate's audit skip list", () => {
    const source = require("fs").readFileSync(require("path").join(__dirname, "..", "gate.ts"), "utf8") as string
    const list = source.slice(source.indexOf("const SKIP_AUDIT"), source.indexOf("]", source.indexOf("const SKIP_AUDIT")))
    expect(list).not.toMatch(/buying-list/)
    expect(list).toMatch(/listing-assistant\\\/duplicates/)
    expect(list).toMatch(/staff\\\/me/)
  })

  it("keeps only the field name of the staff-edited quantities", () => {
    const s = summarizeBody({ quantities: { prod_1: 12, prod_2: 3 } }, "/admin/forecasting/buying-list.csv")
    expect(s.fields).toEqual(["quantities"])
    expect(s.values).toEqual({})
  })
})

describe("activity-log summaries never keep free text or secrets", () => {
  it("keeps the names of the fields and the value of harmless keys only", () => {
    const s = summarizeBody(
      { status: "canceled", amount: 12.5, note: "customer rang from 555-0100", email: "a@b.com", reason: "told me their address is 1 Main St", quantity: 2 },
      "/admin/orders/x"
    )
    expect(s.fields).toEqual(["status", "amount", "note", "email", "reason", "quantity"])
    expect(s.values).toEqual({ status: "canceled", amount: 12.5, quantity: 2 })
    const text = JSON.stringify(s)
    expect(text).not.toMatch(/555-0100|a@b\.com|Main St/)
  })

  it("routes with credentials keep field names only", () => {
    for (const path of ["/admin/users", "/admin/invites", "/admin/api-keys/apk_1/revoke", "/admin/uploads", "/admin/stores/s1"]) {
      const s = summarizeBody({ role: "owner", status: "active", password: "hunter2", token: "t" }, path)
      expect(s.values).toEqual({})
      expect(JSON.stringify(s)).not.toContain("hunter2")
    }
  })

  it("drops string values with spaces, at-signs or over 40 characters, even for safe keys", () => {
    expect(summarizeBody({ status: "two words" }, "/admin/x").values).toEqual({})
    expect(summarizeBody({ handle: "a@b" }, "/admin/x").values).toEqual({})
    expect(summarizeBody({ handle: "x".repeat(41) }, "/admin/x").values).toEqual({})
    expect(summarizeBody({ handle: "blue-dream" }, "/admin/x").values).toEqual({ handle: "blue-dream" })
  })

  it("never throws on odd bodies", () => {
    expect(summarizeBody(null, "/admin/x")).toEqual({ fields: [], values: {} })
    expect(summarizeBody([1, 2], "/admin/x")).toEqual({ fields: [], values: {} })
    expect(summarizeBody("str", "/admin/x")).toEqual({ fields: [], values: {} })
  })

  it("describe stays under 300 characters", () => {
    const fields = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`field_${i}_${"x".repeat(25)}`, 1]))
    expect(describeEntry({ action: "a", outcome: "ok", summary: summarizeBody(fields, "/admin/x") }).length).toBeLessThanOrEqual(300)
  })
})

describe("amounts", () => {
  it("reads major units from the body, and cents divided by 100", () => {
    expect(amountFromBody({ amount_received: "54.98" }, ["amount_received"])).toBe(54.98)
    expect(amountFromBody({ amount: 12 })).toBe(12)
    expect(amountFromBody({ amount_cents: 1250 })).toBe(12.5)
    expect(amountFromBody({ delta: -5 })).toBe(5)
    expect(amountFromBody({ amount: "abc" })).toBeNull()
    expect(amountFromBody(undefined)).toBeNull()
  })

  it("reads a nested response amount", () => {
    expect(amountFromPath({ payout: { amount: "75.5" } }, ["payout", "amount"])).toBe(75.5)
    expect(amountFromPath({ payout: null }, ["payout", "amount"])).toBeNull()
  })

  it("capChanges replaces an oversized object by a marker", () => {
    expect(capChanges({ a: 1 })).toEqual({ a: 1 })
    expect(capChanges({ a: "x".repeat(3000) })).toEqual({ truncated: true })
    expect(capChanges(null)).toBeNull()
  })
})
