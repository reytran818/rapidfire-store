import { DEFAULT_COMPLIANCE_FOOTER, loadEmailRuntimeConfig, recipientsFor } from "../../email/config"
import { alertSettings } from "../../staff/alerts"
import { digestEnabled, digestHour, isDigestWindow } from "../../inventory/low-stock/run"
import { emailSwitchedOff } from "../email-switches"
import { copyFor } from "../email-copy"
import { renderEmailPreview } from "../email-preview"
import { EMAIL_CATALOG } from "../definitions"
import { clearSnapshot, setSnapshot } from "../snapshot"

const row = (key: string, value: unknown) => ({ key, value, previous: null, version: 1, changed_at: new Date().toISOString(), updated_by: null })
beforeEach(() => clearSnapshot())

describe("business details and alert lists reach the email config", () => {
  it("with nothing stored the config is exactly the server's", () => {
    const env = { EMAIL_REPLY_TO: "help@example.com", STAFF_ALERT_EMAILS: "a@example.com", EMAIL_POSTAL_ADDRESS: "1 Main St" }
    const c = loadEmailRuntimeConfig({ ...env, NODE_ENV: "test" })
    expect(c.supportEmail).toBe("help@example.com")
    expect(c.alertRecipients).toBeUndefined()
    expect(recipientsFor(c, "security")).toEqual(["a@example.com"])
    expect(c.complianceFooter).toBe(DEFAULT_COMPLIANCE_FOOTER)
  })

  it("a stored value wins for the real environment only", () => {
    setSnapshot([
      row("business.support_email", "new@example.com"), row("business.postal_address", "2 Side St"),
      row("business.compliance_footer", "Adults 21+ only."), row("business.licence_number", "C10-0000000-LIC"),
      row("alerts.security", ["sec@example.com"]), row("alerts.new_order", ["orders@example.com"]),
    ])
    const c = loadEmailRuntimeConfig()
    expect(c.supportEmail).toBe("new@example.com")
    expect(c.postalAddress).toBe("2 Side St")
    expect(c.complianceFooter).toBe("Adults 21+ only.\nLicence number: C10-0000000-LIC")
    expect(recipientsFor(c, "security")).toEqual(["sec@example.com"])
    expect(recipientsFor(c, "new_order")).toEqual(["orders@example.com"])
    // a kind with no list uses the server list
    expect(recipientsFor(c, "low_stock")).toEqual(c.staffRecipients)
    // a caller's own env is left alone
    expect(loadEmailRuntimeConfig({ NODE_ENV: "test" }).supportEmail).toBeNull()
  })

  it("the licence number never turns the placeholder footer into text that unblocks marketing mail", () => {
    setSnapshot([row("business.licence_number", "C10-0000000-LIC")])
    expect(loadEmailRuntimeConfig().complianceFooter).toBe(DEFAULT_COMPLIANCE_FOOTER)
  })

  it("money threshold and digest hour", () => {
    expect(alertSettings({}).moneyThreshold).toBe(500)
    expect(digestHour()).toBe(Number(process.env.LOW_STOCK_DIGEST_HOUR ?? 8))
    setSnapshot([row("alerts.money_threshold", 0), row("alerts.low_stock_hour", 10)])
    expect(alertSettings().moneyThreshold).toBe(0)
    expect(alertSettings({ STAFF_MONEY_ALERT_THRESHOLD: "100" }).moneyThreshold).toBe(100)
    expect(digestHour()).toBe(10)
    expect(isDigestWindow(Date.UTC(2026, 11, 30, 17, 30))).toBe(false) // 09:30 in Los Angeles, before 10
    expect(isDigestWindow(Date.UTC(2026, 11, 30, 18, 30))).toBe(true) // 10:30
  })
})

describe("email switches and wording", () => {
  it("only the emails that have a switch here can be switched off", () => {
    setSnapshot([row("emails.back_in_stock_enabled", false), row("emails.delivered_enabled", false)])
    expect(emailSwitchedOff("back-in-stock")).toBe(true)
    expect(emailSwitchedOff("order-delivered")).toBe(true)
    for (const id of ["password-reset", "verify-email", "order-confirmation", "order-cancelled", "order-refunded", "staff-security-alert", "staff-action-required"]) {
      expect(emailSwitchedOff(id)).toBe(false)
    }
    clearSnapshot()
    expect(emailSwitchedOff("back-in-stock")).toBe(false)
  })

  it("an unsaved wording renders with escaping, placeholders and a plain-text part; back to original removes it", () => {
    const original = renderEmailPreview("order-confirmation", undefined, "https://shop.example.com")
    const changed = renderEmailPreview("order-confirmation", { subject: "Thanks, order {order_number}", intro: "Hello & welcome to {store_name}" }, "https://shop.example.com")
    if (!original.ok || !changed.ok) throw new Error("preview failed")
    expect(changed.mail.subject).toBe("Thanks, order 82741")
    expect(changed.mail.html).toContain("Hello &amp; welcome to Rapid Fire")
    expect(changed.mail.text).toContain("Hello & welcome to Rapid Fire")
    expect(original.mail.subject).not.toBe(changed.mail.subject)
    expect(renderEmailPreview("order-confirmation", {}, "https://shop.example.com")).toEqual(original)
    // wording shown in a preview never stays behind
    expect(copyFor("order-confirmation")).toBeUndefined()
  })

  it("refuses markup, unknown placeholders, long text and wording for emails that cannot be changed", () => {
    expect(renderEmailPreview("order-confirmation", { subject: "<b>Hi</b>" }, "https://x.example.com").ok).toBe(false)
    expect(renderEmailPreview("order-confirmation", { subject: "Hi {first_name}" }, "https://x.example.com").ok).toBe(false)
    expect(renderEmailPreview("order-confirmation", { intro: "x".repeat(301) }, "https://x.example.com").ok).toBe(false)
    expect(renderEmailPreview("staff-new-order", { subject: "x" }, "https://x.example.com").ok).toBe(false)
    expect(renderEmailPreview("not-an-email", undefined, "https://x.example.com").ok).toBe(false)
  })

  it("a stored wording is what a real render uses (subject and opening line), a broken row is ignored", () => {
    setSnapshot([row("emails.copy.welcome", { subject: "Welcome to {store_name}", intro: "Glad you are here." })])
    expect(copyFor("welcome")).toEqual({ subject: "Welcome to {store_name}", intro: "Glad you are here." })
    setSnapshot([row("emails.copy.welcome", { subject: "<script>" })])
    expect(copyFor("welcome")).toBeUndefined()
  })

  it("every customer email in the list renders with and without wording", () => {
    for (const e of EMAIL_CATALOG.filter((x) => x.editable)) {
      const plain = renderEmailPreview(e.id, undefined, "https://x.example.com")
      const worded = renderEmailPreview(e.id, { subject: "S {store_name}", intro: "Intro line" }, "https://x.example.com")
      expect(plain.ok).toBe(true)
      expect(worded.ok).toBe(true)
      if (worded.ok) expect(worded.mail.text).toContain("Intro line")
    }
  })
})

describe("the low-stock digest switch", () => {
  it("nothing stored: exactly the server variable (on unless LOW_STOCK_DIGEST=off)", () => {
    expect(digestEnabled({})).toBe(true)
    expect(digestEnabled({ LOW_STOCK_DIGEST: "off" })).toBe(false)
    expect(digestEnabled({ LOW_STOCK_DIGEST: "on" })).toBe(true)
  })

  it("a stored switch overlays only the real environment", () => {
    setSnapshot([row("alerts.low_stock_enabled", false)])
    expect(digestEnabled()).toBe(false)
    expect(digestEnabled({ LOW_STOCK_DIGEST: "on" })).toBe(true)
    setSnapshot([row("alerts.low_stock_enabled", true)])
    const saved = process.env.LOW_STOCK_DIGEST
    process.env.LOW_STOCK_DIGEST = "off"
    try { expect(digestEnabled()).toBe(true) } finally { if (saved === undefined) delete process.env.LOW_STOCK_DIGEST; else process.env.LOW_STOCK_DIGEST = saved }
  })
})
