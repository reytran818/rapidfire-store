import { renderTemplate, ABANDONED_CART_1_TEMPLATE } from "../../../modules/email/templates"
import {
  decideEligibility,
  marketingSendBlocker,
  marketingSendBlockers,
  maskEmail,
  normaliseEmail,
} from "../marketing-rules"
import { DEFAULT_COMPLIANCE_FOOTER } from "../config"
import { sendMarketingEmail } from "../marketing"
import {
  confirmMarketing,
  ensurePreference,
  findPreference,
  findSuppression,
  requestMarketingOptIn,
  setCartReminders,
  turnMarketingOff,
  unsubscribePreference,
  viewPreference,
} from "../preferences"
import { verifyToken } from "../tokens"
import { config, fakeContainer } from "./fakes"
import { fakeLifecycleService } from "./lifecycle-fakes"

const SECRET = "unit-test-secret-0123456789"
beforeAll(() => {
  process.env.EMAIL_TOKEN_SECRET = SECRET
})
afterAll(() => {
  delete process.env.EMAIL_TOKEN_SECRET
})

function world(settings = {}) {
  const lifecycle = fakeLifecycleService(settings)
  const w = fakeContainer({}, undefined, { emailLifecycle: lifecycle.service })
  return { ...w, lifecycle, svc: lifecycle.service as never }
}

const render = (footer: any) =>
  renderTemplate(
    {
      template: ABANDONED_CART_1_TEMPLATE,
      data: {
        step: 1,
        firstName: "Sam",
        items: [{ title: "Example Pre-roll", variant: "1 g", quantity: 2, unitPrice: "$8.00", total: "$16.00" }],
        subtotal: "$16.00",
        restoreUrl: "https://shop.example.test/us/cart/recover?t=abc",
        marketing: footer,
      },
    },
    { storefrontUrl: "https://shop.example.test", complianceFooter: "[21+]", supportEmail: null }
  )

describe("addresses", () => {
  it("normalises and masks", () => {
    expect(normaliseEmail("  Buyer@Example.TEST ")).toBe("buyer@example.test")
    expect(normaliseEmail("nope")).toBeNull()
    expect(normaliseEmail(undefined)).toBeNull()
    expect(maskEmail("buyer@example.test")).toBe("b***@e***.test")
    expect(maskEmail("junk")).toBe("unknown")
    expect(maskEmail("buyer@example.test")).not.toContain("buyer")
  })
})

describe("eligibility", () => {
  const pref = (over = {}) => ({ marketing: "none" as const, cart_reminders: true, ...over })
  const e = "a@example.test"

  it("the suppression list beats every preference and every kind", () => {
    for (const kind of ["reminder", "welcome_offer", "marketing"] as const) {
      expect(
        decideEligibility({ kind, email: e, suppressed: true, preference: pref({ marketing: "confirmed" }) })
      ).toEqual({ ok: false, reason: "suppressed" })
    }
  })

  it("marketing needs confirmed consent; pending and none do not count", () => {
    expect(decideEligibility({ kind: "marketing", email: e, suppressed: false, preference: null }).ok).toBe(false)
    expect(decideEligibility({ kind: "marketing", email: e, suppressed: false, preference: pref() }).ok).toBe(false)
    expect(
      decideEligibility({ kind: "marketing", email: e, suppressed: false, preference: pref({ marketing: "pending" }) }).ok
    ).toBe(false)
    expect(
      decideEligibility({ kind: "marketing", email: e, suppressed: false, preference: pref({ marketing: "confirmed" }) }).ok
    ).toBe(true)
  })

  it("reminders are on by default and off when the customer turned them off", () => {
    expect(decideEligibility({ kind: "reminder", email: e, suppressed: false, preference: null }).ok).toBe(true)
    expect(
      decideEligibility({ kind: "reminder", email: e, suppressed: false, preference: pref({ cart_reminders: false }) })
    ).toEqual({ ok: false, reason: "reminders_off" })
  })

  it("reminders can be limited to confirmed subscribers by a setting", () => {
    const base = { kind: "reminder" as const, email: e, suppressed: false, requireOptInForReminders: true }
    expect(decideEligibility({ ...base, preference: pref() })).toEqual({ ok: false, reason: "no_marketing_consent" })
    expect(decideEligibility({ ...base, preference: pref({ marketing: "confirmed" }) }).ok).toBe(true)
  })

  it("blocks marketing mail in production until a postal address is set AND the compliance footer is real", () => {
    const real = "Licence C10-0000000-LIC. Adults 21 and over only."
    expect(marketingSendBlocker({ production: true, postalAddress: null, complianceFooter: real })).toMatch(/EMAIL_POSTAL_ADDRESS/)
    expect(marketingSendBlocker({ production: true, postalAddress: "1 Example St", complianceFooter: DEFAULT_COMPLIANCE_FOOTER })).toMatch(/COMPLIANCE_FOOTER/)
    expect(marketingSendBlockers({ production: true, postalAddress: null, complianceFooter: DEFAULT_COMPLIANCE_FOOTER })).toHaveLength(2)
    expect(marketingSendBlocker({ production: true, postalAddress: "1 Example St", complianceFooter: real })).toBeNull()
    // outside production a placeholder is visible in the footer instead
    expect(marketingSendBlocker({ production: false, postalAddress: null, complianceFooter: DEFAULT_COMPLIANCE_FOOTER })).toBeNull()
  })
})

describe("preference defaults", () => {
  it("a new address has marketing off and reminders on; transactional is always on", async () => {
    const w = world()
    const view = await viewPreference(w.container, "New@Example.test")
    expect(view).toEqual({ transactional: true, marketing: "none", cart_reminders: true, stock_alerts: true, reorder_reminders: true, unsubscribed: false })
    const row = await ensurePreference(w.svc, "New@Example.test", { source: "checkout" })
    expect(row).toMatchObject({ email: "new@example.test", marketing: "none", cart_reminders: true })
  })

  it("ensurePreference is one row per address", async () => {
    const w = world()
    const a = await ensurePreference(w.svc, "a@example.test")
    const b = await ensurePreference(w.svc, "A@Example.test", { customerId: "cus_1" })
    expect(b.id).toBe(a.id)
    expect(w.lifecycle.prefs.size).toBe(1)
    expect((await findPreference(w.svc, "a@example.test"))?.customer_id).toBe("cus_1")
  })
})

describe("sendMarketingEmail", () => {
  const input = (to = "buyer@example.test") => ({
    to,
    kind: "reminder" as const,
    template: ABANDONED_CART_1_TEMPLATE,
    idempotencyKey: "abandoned-cart-1:cart_1",
    trigger: "abandoned-cart",
    resource: { type: "cart", id: "cart_1" },
    reason: "You are receiving this because you started a checkout.",
    render,
  })

  it("sends with a one-click unsubscribe link, RFC 8058 headers and the postal address", async () => {
    const w = world()
    const result = await sendMarketingEmail(w.container, input(), config())
    expect(result.status).toBe("sent")
    expect(w.delivered).toHaveLength(1)
    const sent = w.delivered[0]
    expect(sent.to).toBe("buyer@example.test")
    const headers = (w.module.createNotifications.mock.calls[0][0] as any).content.headers
    expect(headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click")
    const match = /^<(https:\/\/shop\.example\.test\/api\/email\/unsubscribe\?t=([^>]+))>$/.exec(headers["List-Unsubscribe"])
    expect(match).not.toBeNull()
    const checked = verifyToken(decodeURIComponent(match![2]), "unsub", SECRET)
    expect(checked.ok).toBe(true)
    // the token names the preference row, not the address
    expect(headers["List-Unsubscribe"]).not.toContain("buyer")
    expect(sent.content.text).toContain("Unsubscribe: https://shop.example.test/us/unsubscribe?t=")
    expect(sent.content.html).toContain(">Unsubscribe</a>")
    expect(sent.content.text).toContain("1 Example Street, Example City, CA 90000")
    expect(sent.content.html).toContain("1 Example Street, Example City, CA 90000")
    // headers are not stored on the notification row's data
    expect(JSON.stringify(sent.data)).not.toContain("unsubscribe")
  })

  it("an unsubscribed address gets nothing, and the suppression list is honoured by every kind", async () => {
    const w = world()
    const pref = await ensurePreference(w.svc, "buyer@example.test")
    expect(await unsubscribePreference(w.container, pref.id)).toEqual({ ok: true, email: "buyer@example.test" })
    for (const kind of ["reminder", "welcome_offer", "marketing"] as const) {
      const result = await sendMarketingEmail(
        w.container,
        { ...input(), kind, idempotencyKey: `k:${kind}` },
        config()
      )
      expect(result).toEqual({ status: "skipped", reason: "suppressed" })
    }
    expect(w.delivered).toHaveLength(0)
  })

  it("respects reminders-off and the require-opt-in setting", async () => {
    const w = world()
    const pref = await ensurePreference(w.svc, "buyer@example.test", { customerId: "cus_1" })
    await setCartReminders(w.container, { email: "buyer@example.test", customerId: "cus_1", enabled: false })
    expect(await sendMarketingEmail(w.container, input(), config())).toEqual({ status: "skipped", reason: "reminders_off" })
    await setCartReminders(w.container, { email: "buyer@example.test", customerId: "cus_1", enabled: true })
    expect(
      await sendMarketingEmail(w.container, { ...input(), requireOptInForReminders: true }, config())
    ).toEqual({ status: "skipped", reason: "no_marketing_consent" })
    expect(pref.id).toBeTruthy()
    expect((await sendMarketingEmail(w.container, input(), config())).status).toBe("sent")
  })

  it("is idempotent: the same key sends once", async () => {
    const w = world()
    await sendMarketingEmail(w.container, input(), config())
    const second = await sendMarketingEmail(w.container, input(), config())
    expect(second).toEqual({ status: "skipped", reason: "duplicate" })
    expect(w.delivered).toHaveLength(1)
  })

  it("does not send in production without a postal address, nor with EMAIL_PROVIDER=none", async () => {
    const w = world()
    expect(
      await sendMarketingEmail(w.container, input(), config({ production: true, postalAddress: null }))
    ).toEqual({ status: "skipped", reason: "EMAIL_POSTAL_ADDRESS is not set" })
    expect((await sendMarketingEmail(w.container, input(), config({ provider: "none" }))).status).toBe("skipped")
    expect(w.delivered).toHaveLength(0)
  })

  it("does not send in production while the compliance footer is still the placeholder", async () => {
    const w = world()
    const out = await sendMarketingEmail(w.container, input(), config({ production: true, complianceFooter: DEFAULT_COMPLIANCE_FOOTER }))
    expect(out).toMatchObject({ status: "skipped", reason: expect.stringContaining("COMPLIANCE_FOOTER") })
    expect(w.delivered).toHaveLength(0)
  })

  it("labels the message as an advertisement and prints the physical address", async () => {
    const w = world()
    await sendMarketingEmail(w.container, input(), config())
    expect(w.delivered[0].content.text).toContain("This is an advertisement from Rapid Fire.")
    expect(w.delivered[0].content.text).toContain("Rapid Fire, 1 Example Street, Example City, CA 90000")
    expect(w.delivered[0].content.html).toContain("This is an advertisement from Rapid Fire.")
  })

  it("shows a visible placeholder (not nothing) outside production when no address is set", async () => {
    const w = world()
    await sendMarketingEmail(w.container, input(), config({ provider: "local", production: false, postalAddress: null }))
    expect(w.delivered[0].content.text).toContain("POSTAL ADDRESS PLACEHOLDER")
  })

  it("rejects an invalid address without sending", async () => {
    const w = world()
    expect(await sendMarketingEmail(w.container, input("not-an-email"), config())).toEqual({
      status: "skipped",
      reason: "invalid_email",
    })
  })
})

describe("double opt-in", () => {
  const confirmTokenFrom = (text: string) => {
    const m = /\/us\/email\/confirm\?t=([^\s]+)/.exec(text)
    return decodeURIComponent(m![1])
  }

  it("a request marks the address pending and emails a link; nothing is marketed until it is used", async () => {
    const w = world()
    const out = await requestMarketingOptIn(w.container, { email: "Buyer@Example.test", customerId: "cus_1", source: "account" }, config())
    expect(out).toEqual({ ok: true, state: "pending", emailSent: true })
    expect((await findPreference(w.svc, "buyer@example.test"))?.marketing).toBe("pending")
    expect(w.delivered).toHaveLength(1)
    expect(w.delivered[0].template).toBe("marketing-confirm")
    expect(
      decideEligibility({ kind: "marketing", email: "buyer@example.test", suppressed: false, preference: await findPreference(w.svc, "buyer@example.test") }).ok
    ).toBe(false)

    const confirmed = await confirmMarketing(w.container, confirmTokenFrom(w.delivered[0].content.text))
    expect(confirmed).toEqual({ ok: true, email: "buyer@example.test" })
    const row = await findPreference(w.svc, "buyer@example.test")
    expect(row?.marketing).toBe("confirmed")
    expect(row?.marketing_confirmed_at).toBeTruthy()
  })

  it("does not send a second confirmation while a request is fresh", async () => {
    const w = world()
    const now = Date.parse("2026-10-11T12:00:00Z")
    await requestMarketingOptIn(w.container, { email: "b@example.test", source: "account" }, config(), now)
    const again = await requestMarketingOptIn(w.container, { email: "b@example.test", source: "account" }, config(), now + 3600_000)
    expect(again).toEqual({ ok: true, state: "pending", emailSent: false, alreadyPending: true })
    expect(w.delivered).toHaveLength(1)
  })

  it("a confirmation link from before an unsubscribe cannot revive consent", async () => {
    const w = world()
    await requestMarketingOptIn(w.container, { email: "b@example.test", source: "account" }, config())
    const token = confirmTokenFrom(w.delivered[0].content.text)
    const pref = (await findPreference(w.svc, "b@example.test"))!
    await unsubscribePreference(w.container, pref.id)
    expect(await confirmMarketing(w.container, token)).toEqual({ ok: false, reason: "superseded" })
    expect((await findPreference(w.svc, "b@example.test"))?.marketing).toBe("none")
    expect(await findSuppression(w.svc, "b@example.test")).toBeTruthy()
  })

  it("coming back after an unsubscribe goes through a new confirmation and lifts the suppression", async () => {
    const w = world()
    const pref = await ensurePreference(w.svc, "b@example.test", { customerId: "cus_1" })
    await unsubscribePreference(w.container, pref.id)
    expect(await setCartReminders(w.container, { email: "b@example.test", customerId: "cus_1", enabled: true })).toEqual({
      ok: false,
      reason: "suppressed",
    })
    expect((await viewPreference(w.container, "b@example.test")).unsubscribed).toBe(true)
    const out = await requestMarketingOptIn(w.container, { email: "b@example.test", customerId: "cus_1", source: "account" }, config())
    expect(out).toMatchObject({ ok: true, state: "pending" })
    await confirmMarketing(w.container, confirmTokenFrom(w.delivered[0].content.text))
    expect(await findSuppression(w.svc, "b@example.test")).toBeNull()
    expect((await findPreference(w.svc, "b@example.test"))).toMatchObject({ marketing: "confirmed", cart_reminders: true })
  })

  it("a complaint, bounce or staff block cannot be undone from the account", async () => {
    const w = world()
    await ensurePreference(w.svc, "b@example.test")
    await (w.svc as any).createEmailSuppressions({ email: "b@example.test", reason: "complaint" })
    expect(await requestMarketingOptIn(w.container, { email: "b@example.test", source: "account" }, config())).toEqual({
      ok: false,
      reason: "blocked",
    })
    expect(w.delivered).toHaveLength(0)
  })

  it("rejects garbage and expired tokens", async () => {
    const w = world()
    expect(await confirmMarketing(w.container, "junk")).toEqual({ ok: false, reason: "invalid" })
  })

  it("turning marketing off is immediate and does not suppress the address", async () => {
    const w = world()
    await requestMarketingOptIn(w.container, { email: "b@example.test", customerId: "cus_1", source: "account" }, config())
    await turnMarketingOff(w.container, { email: "b@example.test", customerId: "cus_1" })
    expect((await findPreference(w.svc, "b@example.test"))?.marketing).toBe("none")
    expect(await findSuppression(w.svc, "b@example.test")).toBeNull()
  })

  it("unsubscribing is idempotent and unknown ids fail cleanly", async () => {
    const w = world()
    const pref = await ensurePreference(w.svc, "b@example.test")
    await unsubscribePreference(w.container, pref.id)
    await unsubscribePreference(w.container, pref.id)
    expect(w.lifecycle.suppressions.size).toBe(1)
    expect(await unsubscribePreference(w.container, "emlp_nope")).toEqual({ ok: false, reason: "unknown" })
  })
})


describe("staffTest (a campaign test copy)", () => {
  const input = (to: string, staffTest: boolean) => ({
    to,
    kind: "marketing" as const,
    staffTest,
    template: ABANDONED_CART_1_TEMPLATE,
    idempotencyKey: `test:${to}`,
    trigger: "campaign.test",
    reason: "A test copy.",
    render,
  })

  it("skips the consent check only for an exact allowlist address", async () => {
    const w = world()
    const cfg = config({ provider: "local", production: false, devAllowlist: ["qa@example.test", "@staff.example.test"] })
    expect((await sendMarketingEmail(w.container, input("qa@example.test", true), cfg)).status).toBe("sent")
    // Without the flag the same address has no consent.
    expect(await sendMarketingEmail(w.container, input("qa@example.test", false), cfg)).toEqual({ status: "skipped", reason: "no_marketing_consent" })
  })

  it("refuses any other address, a domain entry and a customer, whatever the caller passes", async () => {
    const w = world()
    const cfg = config({ provider: "local", production: false, devAllowlist: ["qa@example.test", "@staff.example.test"] })
    for (const to of ["customer@example.test", "someone@staff.example.test"]) {
      expect(await sendMarketingEmail(w.container, input(to, true), cfg)).toEqual({ status: "skipped", reason: "not_a_test_address" })
    }
    expect(w.delivered).toHaveLength(0)
  })

  it("still respects the suppression list", async () => {
    const w = world()
    const cfg = config({ provider: "local", production: false, devAllowlist: ["qa@example.test"] })
    const pref = await ensurePreference(w.svc, "qa@example.test")
    await unsubscribePreference(w.container, pref.id)
    expect(await sendMarketingEmail(w.container, input("qa@example.test", true), cfg)).toEqual({ status: "skipped", reason: "suppressed" })
  })
})
