import { BACK_IN_STOCK_TEMPLATE, STOCK_ALERT_CONFIRM_TEMPLATE } from "../../../modules/email/templates"
import { config, fakeContainer, fakeNotificationModule } from "../../email/__tests__/fakes"
import { fakeLifecycleService } from "../../email/__tests__/lifecycle-fakes"
import { stockConfirmToken, unsubscribeToken } from "../../email/tokens"
import { confirmStockAlert, listAllStockAlerts, notifyRestocked, publicOutcome, requestStockAlert, type CatalogReads } from "../service"
import { DAY_MS } from "../rules"

const SECRET = "unit-test-secret-0123456789"
const NOW = Date.now()
const VARIANT = "variant_eighth"
const FACT = {
  variant_id: VARIANT,
  variant_title: "1/8 oz",
  product_id: "prod_flower",
  product_title: "Example Flower",
  product_handle: "example-flower",
  product_status: "published",
}

beforeAll(() => {
  process.env.EMAIL_TOKEN_SECRET = SECRET
})
afterAll(() => {
  delete process.env.EMAIL_TOKEN_SECRET
})

/** Catalog reads with fixed stock: `units` is the purchasable count of the eighth (0 = sold out). */
function reads(units: number | null, facts: Record<string, unknown> = FACT): CatalogReads {
  return {
    sellableSizes: async () => new Map([[VARIANT, units]]),
    variantFacts: async (_c, ids) => new Map(ids.filter((id) => id === VARIANT).map((id) => [id, facts as never])),
  }
}

function world(opts: { provider?: "sendgrid" | "none"; settings?: Record<string, unknown> } = {}) {
  const lifecycle = fakeLifecycleService(opts.settings as never)
  const notification = fakeNotificationModule()
  const w = fakeContainer({}, notification, { emailLifecycle: lifecycle.service })
  return {
    container: w.container as never,
    cfg: config(opts.provider ? { provider: opts.provider } : {}),
    notification,
    lifecycle,
    stock: lifecycle.stock,
    prefs: lifecycle.prefs,
  }
}

const rowFor = (w: ReturnType<typeof world>) => [...w.stock.values()][0] as Record<string, any>

describe("requesting a back-in-stock notice", () => {
  it("does nothing for a size that can be bought now", async () => {
    const w = world()
    const out = await requestStockAlert(w.container, { variantId: VARIANT, email: "a@example.com", customerId: null }, w.cfg, NOW, reads(3))
    expect(out.outcome).toBe("in_stock")
    expect(w.stock.size).toBe(0)
    expect(w.notification.delivered).toHaveLength(0)
  })

  it("refuses a variant or product that is not published", async () => {
    const w = world()
    const out = await requestStockAlert(
      w.container,
      { variantId: VARIANT, email: "a@example.com", customerId: null },
      w.cfg,
      NOW,
      reads(0, { ...FACT, product_status: "draft" })
    )
    expect(out.outcome).toBe("unavailable")
    const missing = await requestStockAlert(w.container, { variantId: "nope", email: "a@example.com", customerId: null }, w.cfg, NOW, reads(0))
    expect(missing.outcome).toBe("unavailable")
  })

  it("a signed-in customer's address is not trusted either: pending, one confirmation email, the customer id kept", async () => {
    const w = world()
    const out = await requestStockAlert(w.container, { variantId: VARIANT, email: "Buyer@Example.com", customerId: "cus_1" }, w.cfg, NOW, reads(0))
    expect(out.outcome).toBe("confirmation_sent")
    const row = rowFor(w)
    expect(row.status).toBe("pending")
    expect(row.customer_id).toBe("cus_1")
    expect(row.email).toBe("buyer@example.com")
    expect(w.notification.delivered.filter((m) => m.template === STOCK_ALERT_CONFIRM_TEMPLATE)).toHaveLength(1)
    // nothing is mailed as a back-in-stock notice until the link is used
    expect(w.notification.delivered.filter((m) => m.template === BACK_IN_STOCK_TEMPLATE)).toHaveLength(0)
    const sum = await notifyRestocked(w.container, w.cfg, NOW + 1000, reads(3))
    expect(sum.checked).toBe(0)
  })

  it("a guest is pending until the confirmation link is used, and gets one confirmation email", async () => {
    const w = world()
    const out = await requestStockAlert(w.container, { variantId: VARIANT, email: "guest@example.com", customerId: null }, w.cfg, NOW, reads(0))
    expect(out.outcome).toBe("confirmation_sent")
    expect(rowFor(w).status).toBe("pending")
    expect(w.notification.delivered).toHaveLength(1)
    const mail = w.notification.delivered[0]
    expect(mail.template).toBe(STOCK_ALERT_CONFIRM_TEMPLATE)
    expect(mail.content.html).toContain("/us/stock-alerts/confirm?t=")

    const repeat = await requestStockAlert(w.container, { variantId: VARIANT, email: "guest@example.com", customerId: null }, w.cfg, NOW + 1000, reads(0))
    expect(repeat.outcome).toBe("confirmation_pending")
    expect(w.notification.delivered).toHaveLength(1)
  })

  it("an address on the suppression list gets no row and no email", async () => {
    const w = world()
    w.lifecycle.suppressions.set("sup_1", { id: "sup_1", email: "stop@example.com", reason: "unsubscribed" })
    const out = await requestStockAlert(w.container, { variantId: VARIANT, email: "stop@example.com", customerId: null }, w.cfg, NOW, reads(0))
    expect(out.outcome).toBe("suppressed")
    expect(publicOutcome(out.outcome, false)).toBe("confirmation_sent")
    expect(w.stock.size).toBe(0)
    expect(w.notification.delivered).toHaveLength(0)
  })

  it("nothing is sent without a configured provider: the guest is told so and the request is closed so they can ask again", async () => {
    const w = world({ provider: "none" })
    const out = await requestStockAlert(w.container, { variantId: VARIANT, email: "guest@example.com", customerId: null }, w.cfg, NOW, reads(0))
    expect(out.outcome).toBe("not_sent")
    expect(publicOutcome(out.outcome, false)).toBe("not_sent")
    expect(rowFor(w).status).toBe("cancelled")
    expect(w.notification.delivered).toHaveLength(0)
    const retry = await requestStockAlert(w.container, { variantId: VARIANT, email: "guest@example.com", customerId: null }, w.cfg, NOW + 1000, reads(0))
    expect(retry.outcome).toBe("not_sent")
    expect(w.stock.size).toBe(1)
  })

  it("a signed-in customer whose stock-alert switch is off is told so and nothing is stored", async () => {
    const w = world()
    w.prefs.set("emlp_1", { id: "emlp_1", email: "buyer@example.com", customer_id: "cus_1", marketing: "none", cart_reminders: true, stock_alerts: false, reorder_reminders: true })
    const out = await requestStockAlert(w.container, { variantId: VARIANT, email: "buyer@example.com", customerId: "cus_1" }, w.cfg, NOW, reads(0))
    expect(out.outcome).toBe("alerts_off")
    expect(publicOutcome(out.outcome, true)).toBe("alerts_off")
    expect(w.stock.size).toBe(0)
  })

  it("a signed-in customer on the suppression list is told alerts are off", async () => {
    const w = world()
    w.lifecycle.suppressions.set("sup_1", { id: "sup_1", email: "buyer@example.com", reason: "unsubscribed" })
    const out = await requestStockAlert(w.container, { variantId: VARIANT, email: "buyer@example.com", customerId: "cus_1" }, w.cfg, NOW, reads(0))
    expect(out.outcome).toBe("alerts_off")
    expect(w.stock.size).toBe(0)
  })

  it("a double tap by a signed-in customer never fails and sends one confirmation", async () => {
    const w = world()
    const args = { variantId: VARIANT, email: "buyer@example.com", customerId: "cus_1" }
    const [a, b] = await Promise.all([
      requestStockAlert(w.container, args, w.cfg, NOW, reads(0)),
      requestStockAlert(w.container, args, w.cfg, NOW, reads(0)),
    ])
    expect([a.outcome, b.outcome].sort()).toEqual(["confirmation_pending", "confirmation_sent"])
    expect(w.stock.size).toBe(1)
    expect(w.notification.delivered.filter((m) => m.template === STOCK_ALERT_CONFIRM_TEMPLATE)).toHaveLength(1)
  })

  it("once the owner of a signed-in customer's address uses the link, the request is live and keeps the customer id", async () => {
    const w = world()
    await requestStockAlert(w.container, { variantId: VARIANT, email: "buyer@example.com", customerId: "cus_1" }, w.cfg, NOW, reads(0))
    const row = rowFor(w)
    const token = stockConfirmToken(row.id, NOW, SECRET, NOW)
    expect((await confirmStockAlert(w.container, token, NOW + 1000)).outcome).toBe("confirmed")
    expect(rowFor(w).customer_id).toBe("cus_1")
    const sum = await notifyRestocked(w.container, w.cfg, NOW + 2000, reads(3))
    expect(sum.sent).toBe(1)
  })
})

describe("confirming a guest request", () => {
  async function pendingRequest() {
    const w = world()
    await requestStockAlert(w.container, { variantId: VARIANT, email: "guest@example.com", customerId: null }, w.cfg, NOW, reads(0))
    return w
  }

  it("the emailed link makes the request live for 90 days, once", async () => {
    const w = await pendingRequest()
    const row = rowFor(w)
    const token = stockConfirmToken(row.id, new Date(row.requested_at).getTime(), SECRET, NOW)
    const ok = await confirmStockAlert(w.container, token, NOW)
    expect(ok.outcome).toBe("confirmed")
    expect(rowFor(w).status).toBe("active")
    expect(await confirmStockAlert(w.container, token, NOW)).toMatchObject({ outcome: "already_active" })
  })

  it("a link for an older request never confirms a newer one", async () => {
    const w = await pendingRequest()
    const row = rowFor(w)
    const oldToken = stockConfirmToken(row.id, new Date(row.requested_at).getTime() - 5000, SECRET, NOW)
    expect(await confirmStockAlert(w.container, oldToken, NOW)).toMatchObject({ outcome: "superseded" })
    expect(rowFor(w).status).toBe("pending")
  })

  it("refuses a token for another purpose, and an expired link", async () => {
    const w = await pendingRequest()
    const row = rowFor(w)
    const unsub = unsubscribeToken(row.id, SECRET)
    expect(await confirmStockAlert(w.container, unsub, NOW)).toMatchObject({ outcome: "invalid" })
    const token = stockConfirmToken(row.id, new Date(row.requested_at).getTime(), SECRET, NOW)
    expect(await confirmStockAlert(w.container, token, NOW + 8 * DAY_MS)).toMatchObject({ outcome: "expired" })
  })

  it("an address that unsubscribed cannot be confirmed into a watch", async () => {
    const w = await pendingRequest()
    const row = rowFor(w)
    w.lifecycle.suppressions.set("sup_2", { id: "sup_2", email: "guest@example.com", reason: "unsubscribed" })
    const token = stockConfirmToken(row.id, new Date(row.requested_at).getTime(), SECRET, NOW)
    expect(await confirmStockAlert(w.container, token, NOW)).toMatchObject({ outcome: "suppressed" })
    expect(rowFor(w).status).toBe("pending")
  })
})

describe("the back-in-stock email", () => {
  /** A confirmed (live) request: asked, then the emailed link used. The confirmation email is cleared from the outbox. */
  async function live(customerId: string | null = "cus_1", email = "buyer@example.com") {
    const w = world()
    await requestStockAlert(w.container, { variantId: VARIANT, email, customerId }, w.cfg, NOW, reads(0))
    await confirmStockAlert(w.container, stockConfirmToken(rowFor(w).id, NOW, SECRET, NOW), NOW + 1000)
    w.notification.delivered.length = 0
    return w
  }

  it("is sent exactly once when the size is buyable, and the request is then closed", async () => {
    const w = await live()
    const first = await notifyRestocked(w.container, w.cfg, Date.now(), reads(4))
    expect(first.sent).toBe(1)
    const sent = w.notification.delivered.filter((m) => m.template === BACK_IN_STOCK_TEMPLATE)
    expect(sent).toHaveLength(1)
    expect(sent[0].content.html).toContain("/us/products/example-flower")
    expect(rowFor(w).status).toBe("sent")

    const second = await notifyRestocked(w.container, w.cfg, Date.now(), reads(4))
    expect(second.sent).toBe(0)
    expect(w.notification.delivered.filter((m) => m.template === BACK_IN_STOCK_TEMPLATE)).toHaveLength(1)
  })

  it("sends at most the per-run limit and leaves the rest waiting for the next run (the burst after the switch comes back on)", async () => {
    const w = world()
    for (const email of ["a@example.com", "b@example.com", "c@example.com"]) {
      await requestStockAlert(w.container, { variantId: VARIANT, email, customerId: null }, w.cfg, NOW, reads(0))
      const row = [...w.stock.values()].find((r) => r.email === email)!
      await confirmStockAlert(w.container, stockConfirmToken(row.id, NOW, SECRET, NOW), NOW + 1000)
    }
    w.notification.delivered.length = 0
    const first = await notifyRestocked(w.container, w.cfg, Date.now(), reads(4), { maxPerRun: 2 })
    expect(first).toMatchObject({ sent: 2, held: 1 })
    expect([...w.stock.values()].filter((r) => r.status === "active")).toHaveLength(1)
    const second = await notifyRestocked(w.container, w.cfg, Date.now(), reads(4), { maxPerRun: 2 })
    expect(second).toMatchObject({ sent: 1, held: 0 })
    expect(w.notification.delivered.filter((m) => m.template === BACK_IN_STOCK_TEMPLATE)).toHaveLength(3)
  })

  it("stays waiting while the size is still sold out", async () => {
    const w = await live()
    const out = await notifyRestocked(w.container, w.cfg, Date.now(), reads(0))
    expect(out.sent).toBe(0)
    expect(out.held).toBe(1)
    expect(rowFor(w).status).toBe("active")
  })

  it("is held, not dropped, at the daily cap of three per address", async () => {
    const w = await live()
    for (let i = 0; i < 3; i += 1) {
      await w.notification.module.createNotifications({
        to: "buyer@example.com",
        template: BACK_IN_STOCK_TEMPLATE,
        idempotency_key: `earlier-${i}`,
        data: {},
        content: { subject: "x", html: "", text: "" },
      } as never)
    }
    const out = await notifyRestocked(w.container, w.cfg, Date.now(), reads(4))
    expect(out.sent).toBe(0)
    expect(rowFor(w).status).toBe("active")
  })

  it("is cancelled, not sent, for an address that was suppressed meanwhile", async () => {
    const w = await live()
    w.lifecycle.suppressions.set("sup_3", { id: "sup_3", email: "buyer@example.com", reason: "unsubscribed" })
    const out = await notifyRestocked(w.container, w.cfg, Date.now(), reads(4))
    expect(out.cancelled).toBe(1)
    expect(rowFor(w).status).toBe("cancelled")
    expect(w.notification.delivered).toHaveLength(0)
  })

  it("is cancelled when the customer turned stock alerts off", async () => {
    const w = await live()
    // sending the confirmation email already created this address's preference row: switch that one off
    const existing = [...w.prefs.values()].find((p: any) => p.email === "buyer@example.com") as any
    if (existing) existing.stock_alerts = false
    else w.prefs.set("emlp_x", { id: "emlp_x", email: "buyer@example.com", marketing: "none", cart_reminders: true, stock_alerts: false })
    const out = await notifyRestocked(w.container, w.cfg, Date.now(), reads(4))
    expect(out.cancelled).toBe(1)
    expect(w.notification.delivered).toHaveLength(0)
  })

  it("is held (not sent, not closed) when no provider is configured", async () => {
    const w = await live()
    const off = { ...w, cfg: config({ provider: "none" }) }
    const out = await notifyRestocked(off.container, off.cfg, Date.now(), reads(4))
    expect(out.sent).toBe(0)
    expect(rowFor(w).status).toBe("active")
  })

  it("expires a live request once its lifetime has passed", async () => {
    const w = await live()
    const out = await notifyRestocked(w.container, w.cfg, NOW + 91 * DAY_MS, reads(4))
    expect(out.expired).toBe(1)
    expect(rowFor(w).status).toBe("expired")
    expect(w.notification.delivered).toHaveLength(0)
  })
})

describe("review findings", () => {
  async function live() {
    const w = world()
    await requestStockAlert(w.container, { variantId: VARIANT, email: "buyer@example.com", customerId: "cus_1" }, w.cfg, NOW, reads(0))
    await confirmStockAlert(w.container, stockConfirmToken(rowFor(w).id, NOW, SECRET, NOW), NOW + 1000)
    w.notification.delivered.length = 0
    return w
  }
  async function seed(w: ReturnType<typeof world>, count: number, variant: string, start = 0) {
    for (let i = 0; i < count; i += 1) {
      await (w.lifecycle.service as any).createStockAlerts({
        email: `person${start + i}@example.com`,
        customer_id: `cus_${start + i}`,
        product_id: "prod_flower",
        variant_id: variant,
        status: "active",
        requested_at: new Date(NOW - 10_000_000 + (start + i) * 1000),
        confirmed_at: new Date(NOW - 10_000_000),
        expires_at: new Date(NOW + 80 * DAY_MS),
        notified_at: null,
      })
    }
  }

  it("pages through every live request, so more than 500 sold-out requests never starve a newer one", async () => {
    const w = world()
    await seed(w, 520, "variant_sold_out")
    await seed(w, 1, VARIANT, 520)
    const all = await listAllStockAlerts(w.lifecycle.service as never, { status: "active" })
    expect(all).toHaveLength(521)
    const both: CatalogReads = {
      sellableSizes: async () => new Map<string, number | null>([[VARIANT, 4], ["variant_sold_out", 0]]),
      variantFacts: async (_c, ids) =>
        new Map(ids.map((id) => [id, { ...FACT, variant_id: id }] as [string, never])),
    }
    const out = await notifyRestocked(w.container, w.cfg, NOW, both)
    expect(out.checked).toBe(521)
    expect(out.sent).toBe(1)
    expect(out.held).toBe(520)
  })

  it("expires more than 500 overdue requests in one run", async () => {
    const w = world()
    await seed(w, 510, VARIANT)
    const out = await notifyRestocked(w.container, w.cfg, NOW + 91 * DAY_MS, reads(0))
    expect(out.expired).toBe(510)
  })

  it("closes a request whose email already went out but whose row update failed", async () => {
    const w = await live()
    const svc = w.lifecycle.service as any
    const realUpdate = svc.updateStockAlerts
    svc.updateStockAlerts = async () => {
      throw new Error("database went away")
    }
    await expect(notifyRestocked(w.container, w.cfg, Date.now(), reads(4))).rejects.toThrow("database went away")
    svc.updateStockAlerts = realUpdate
    expect(rowFor(w).status).toBe("active")
    const again = await notifyRestocked(w.container, w.cfg, Date.now(), reads(4))
    expect(again.sent).toBe(1)
    expect(again.held).toBe(0)
    expect(rowFor(w).status).toBe("sent")
    expect(w.notification.delivered.filter((m) => m.template === BACK_IN_STOCK_TEMPLATE)).toHaveLength(1)
  })

  it("tells an anonymous caller the same thing whatever the address state is", () => {
    for (const hidden of ["suppressed", "already_active", "confirmation_pending", "throttled"] as const) {
      expect(publicOutcome(hidden, false)).toBe("confirmation_sent")
    }
    expect(publicOutcome("not_sent", true)).toBe("not_sent")
    // a real send failure stays visible to a guest: no mail is coming
    expect(publicOutcome("not_sent", false)).toBe("not_sent")
    expect(publicOutcome("in_stock", false)).toBe("in_stock")
  })
})
