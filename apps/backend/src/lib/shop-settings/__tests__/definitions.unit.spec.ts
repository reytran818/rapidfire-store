import {
  EMAIL_CATALOG, SETTINGS, SERVER_ONLY, normaliseDashboardBlocks, resolveDashboardBlocks, settingDef, validateValue, fillPlaceholders, unknownPlaceholders,
} from "../definitions"
import { clearSnapshot, resolveSetting, setSnapshot, stored } from "../snapshot"

beforeEach(() => clearSnapshot())

describe("shop settings definitions", () => {
  it("has unique keys, an owner-only permission and a default that passes its own validation", () => {
    const keys = SETTINGS.map((d) => d.key)
    expect(new Set(keys).size).toBe(keys.length)
    for (const def of SETTINGS) {
      expect(def.permission).toBe("settings.edit")
      expect(def.label.length).toBeGreaterThan(3)
      expect(def.usedBy.length).toBeGreaterThan(2)
      // A default may be "unset" (empty list / empty text); everything else must be valid as written.
      if (def.kind === "email_list" || def.default === "") continue
      expect(validateValue(def, def.default)).toEqual({ ok: true, value: def.default })
    }
  })

  it("refuses an unknown key", () => {
    expect(settingDef("business.nothing")).toBeUndefined()
    expect(() => resolveSetting("business.nothing")).toThrow()
  })

  // Nothing changes on the day it goes live: with no stored row every key answers its server value, else its default.
  it.each(SETTINGS.map((d) => [d.key, d] as const))("%s: empty store answers server value or default", (key, def) => {
    expect(stored(key)).toBeUndefined()
    expect(resolveSetting(key, {})).toEqual({ value: def.default, source: "default" })
    if (def.env) {
      const sample = def.kind === "email_list" ? "a@example.com, b@example.com" : def.kind === "boolean" ? "true" : def.kind === "text" || def.kind === "email" ? (def.kind === "email" ? "x@example.com" : "Some text") : "7"
      const r = resolveSetting(key, { [def.env]: sample })
      expect(r.source).toBe("server")
    }
  })

  it("a stored value wins over the server value, and an unusable row is ignored", () => {
    const row = { key: "orders.cashapp_auto_cancel_hours", previous: null, version: 1, changed_at: new Date().toISOString(), updated_by: null }
    setSnapshot([{ ...row, value: 36 }])
    expect(resolveSetting("orders.cashapp_auto_cancel_hours", { CASHAPP_AUTO_CANCEL_HOURS: "72" })).toEqual({ value: 36, source: "stored" })
    const warn = jest.fn()
    setSnapshot([{ ...row, value: 99999 }, { ...row, key: "made.up", value: 1 }], { warn })
    expect(resolveSetting("orders.cashapp_auto_cancel_hours", { CASHAPP_AUTO_CANCEL_HOURS: "72" })).toEqual({ value: 72, source: "server" })
    expect(warn).toHaveBeenCalledTimes(2)
  })

  describe("validation", () => {
    const v = (key: string, input: unknown) => validateValue(settingDef(key)!, input)
    it("limits numbers", () => {
      expect(v("orders.cashapp_auto_cancel_hours", 0).ok).toBe(false)
      expect(v("orders.cashapp_auto_cancel_hours", 721).ok).toBe(false)
      expect(v("orders.cashapp_auto_cancel_hours", 1.5).ok).toBe(false)
      expect(v("orders.cashapp_auto_cancel_hours", "48").ok).toBe(false)
      expect(v("orders.cashapp_auto_cancel_hours", 48).ok).toBe(true)
      expect(v("alerts.low_stock_hour", 24).ok).toBe(false)
      expect(v("orders.cashapp_max_open_unpaid", 0).ok).toBe(true)
    })
    it("keeps text plain, short and tidy", () => {
      expect(v("business.contact_hours", "<b>Mon</b>").ok).toBe(false)
      expect(v("business.contact_hours", "x".repeat(121)).ok).toBe(false)
      expect(v("business.contact_hours", "  Mon   to Fri ")).toEqual({ ok: true, value: "Mon to Fri" })
      expect(v("business.postal_address", "1 Main St\u0007").ok).toBe(false)
      expect(v("business.compliance_footer", "Line one\r\n\r\n\r\nLine two")).toEqual({ ok: true, value: "Line one\n\nLine two" })
    })
    it("checks emails and contact shapes", () => {
      expect(v("business.support_email", "help@example.com").ok).toBe(true)
      expect(v("business.support_email", "help@example").ok).toBe(false)
      expect(v("business.support_email", "").ok).toBe(true)
      expect(v("business.contact_phone", "+14155550100").ok).toBe(true)
      expect(v("business.contact_phone", "call me").ok).toBe(false)
      expect(v("business.contact_signal", "https://example.com/x").ok).toBe(false)
      expect(v("business.contact_telegram", "abcd").ok).toBe(false)
    })
    it("alert lists need real, unique addresses and at least one", () => {
      expect(v("alerts.security", ["A@Example.com", "a@example.com", "b@example.com"])).toEqual({ ok: true, value: ["a@example.com", "b@example.com"] })
      expect(v("alerts.security", [])).toMatchObject({ ok: false })
      expect(v("alerts.security", ["not an address"])).toMatchObject({ ok: false })
      expect(v("alerts.security", Array.from({ length: 11 }, (_, i) => `u${i}@example.com`)).ok).toBe(false)
    })
    it("email wording: only listed placeholders, no markup, length limits", () => {
      const key = "emails.copy.order-confirmation"
      expect(v(key, { subject: "Thanks! Order {order_number} at {store_name}", intro: "We are on it." }).ok).toBe(true)
      expect(v(key, { subject: "Hi {first_name}" }).ok).toBe(false)
      expect(v(key, { subject: "<script>alert(1)</script>" }).ok).toBe(false)
      expect(v(key, { subject: "x".repeat(121) }).ok).toBe(false)
      expect(v(key, { intro: "x".repeat(301) }).ok).toBe(false)
      expect(v(key, { other: "x" }).ok).toBe(false)
      expect(v(key, { subject: "stray { brace" }).ok).toBe(false)
      expect(v("emails.copy.welcome", { subject: "Order {order_number}" }).ok).toBe(false)
      expect(v(key, { subject: "  ", intro: "" })).toEqual({ ok: true, value: {} })
    })
  })

  it("the email list never makes the must-send emails switchable or any staff email editable", () => {
    const mustSend = ["password-reset", "verify-email", "order-confirmation", "order-cancelled", "order-refunded", "claim-your-account"]
    for (const id of mustSend) expect(EMAIL_CATALOG.find((e) => e.id === id)?.optional).toBeNull()
    expect(EMAIL_CATALOG.filter((e) => e.audience === "staff").every((e) => !e.editable && e.optional === null)).toBe(true)
    expect(SETTINGS.some((d) => d.key === "emails.copy.staff-new-order")).toBe(false)
  })

  it("dashboard: current order is always first and on", () => {
    expect(normaliseDashboardBlocks(["buyAgain", "current", "rewards"])).toEqual(["current", "buyAgain", "rewards"])
    expect(normaliseDashboardBlocks([])).toEqual(["current"])
    expect(v2("dashboard.blocks", ["rewards", "made_up"]).ok).toBe(false)
  })

  it("dashboard: a block added to the shop later shows at its default place unless staff turned it off", () => {
    const defaults = ["current", "buyAgain", "recent", "guestNote", "credit", "refer", "suggestions", "viewed"]
    // Staff saved before "refer" existed: order of all blocks they knew, plus the one they turned off.
    const saved = ["current", "credit", "buyAgain", "recent", "guestNote", "suggestions", "viewed"]
    expect(resolveDashboardBlocks(defaults, saved, ["recent"])).toEqual(["current", "credit", "refer", "buyAgain", "guestNote", "suggestions", "viewed"])
    expect(resolveDashboardBlocks(defaults, saved, ["refer"])).toEqual(["current", "credit", "buyAgain", "recent", "guestNote", "suggestions", "viewed"])
    // never stored at all: the default list. Hidden current is ignored.
    expect(resolveDashboardBlocks(defaults, [], [])).toEqual(defaults)
    expect(resolveDashboardBlocks(defaults, [], ["current", "viewed"])).toEqual(defaults.filter((i) => i !== "viewed"))
    // a new first-position default lands right after "current".
    expect(resolveDashboardBlocks(["current", "invented", "recent"], ["current", "recent"], [])).toEqual(["current", "invented", "recent"])
  })

  it("never lists a secret as a setting", () => {
    expect(SETTINGS.filter((d) => !d.key.startsWith("emails.copy.")).some((d) => /KEY|SECRET|TOKEN|PASSWORD|WALLET|CASHTAG/i.test(d.key + (d.env ?? "")))).toBe(false)
    expect(SERVER_ONLY.length).toBeGreaterThan(5)
  })

  it("placeholders", () => {
    expect(unknownPlaceholders("a {store_name} b {x}", ["store_name"])).toEqual(["x"])
    expect(fillPlaceholders("Order {order_number}", { order_number: "12" })).toBe("Order 12")
  })
})

function v2(key: string, input: unknown) {
  return validateValue(settingDef(key)!, input)
}
