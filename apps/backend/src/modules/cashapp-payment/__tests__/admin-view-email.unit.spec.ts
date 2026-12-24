import { redactAdminEmail } from "../lib/views"

describe("Cash App admin view email (audit F7)", () => {
  const view = { payment_id: "pay_1", email: "buyer.name@example.com", reference: "RF-7K2Q" }

  it("masks the address for a caller without customer export access", () => {
    const out = redactAdminEmail(view, false)
    expect(out.email).not.toContain("buyer.name")
    expect(out.email).toMatch(/@/)
    expect(out.reference).toBe("RF-7K2Q")
  })

  it("keeps the address for a caller who may see customer details", () => {
    expect(redactAdminEmail(view, true).email).toBe("buyer.name@example.com")
  })

  it("leaves a missing address null", () => {
    expect(redactAdminEmail({ ...view, email: null }, false).email).toBeNull()
  })
})

it("keeps capture publication bookkeeping out of the staff activity display", () => {
  const { toAdminView } = require("../lib/views")
  const { loadCashAppConfig } = require("../lib/config")
  const loaded = {
    payment: { id: "pay_a", amount_cents: 5699, currency_code: "usd", captured_at: "2026-10-10T12:00:00Z", capture_count: 1 },
    order: null, record: null,
  }
  const events = ["marked_paid", "capture_published"].map((action) => ({
    id: `event_${action}`, cashapp_payment_id: "capay_a", action, actor_type: "system", actor_id: null, details: {},
  }))
  const view = toAdminView(loaded, loadCashAppConfig({}), new Date("2026-10-10T12:00:00Z"), events)
  expect(view.events.map((event: { action: string }) => event.action)).toEqual(["marked_paid"])
})
