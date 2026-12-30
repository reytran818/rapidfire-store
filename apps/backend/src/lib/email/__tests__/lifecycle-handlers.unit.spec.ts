import { ensurePreference, unsubscribePreference } from "../preferences"
import { toLogRow, retryPlan } from "../log"
import { retryNotification } from "../retry"
import { SUPERSEDED_MARKER, sendEmail } from "../send"
import { handleDeliveryCreated, handlePaymentRefunded } from "../status-emails"
import { handleCustomerCreated, handleVerificationRequested } from "../welcome"
import { handleOrderPlaced } from "../order-emails"
import { renderTemplate, WELCOME_TEMPLATE } from "../../../modules/email/templates"
import { config, fakeContainer, fakeNotificationModule, rawOrder } from "./fakes"
import { fakeLifecycleService } from "./lifecycle-fakes"

const SECRET = "unit-test-secret-0123456789"
beforeAll(() => {
  process.env.EMAIL_TOKEN_SECRET = SECRET
})
afterAll(() => {
  delete process.env.EMAIL_TOKEN_SECRET
})

const NOW = Date.parse("2026-10-11T12:00:00Z")
const newCustomer = (over: Record<string, unknown> = {}) => ({
  id: "cus_new",
  email: "new@example.test",
  first_name: "Sam",
  has_account: true,
  created_at: new Date(NOW - 60_000).toISOString(),
  metadata: {},
  loyalty_account: null,
  ...over,
})

function world(
  over: { customers?: any[]; orders?: any[]; payments?: any[]; fulfillments?: any[]; orderChangeActions?: any[]; settings?: any; notifications?: any; promotions?: any[] | "throws" } = {}
) {
  const lifecycle = fakeLifecycleService(over.settings ?? {})
  const promotions = over.promotions ?? [{ id: "promo_1", code: "WELCOME10", status: "active", campaign: null }]
  const promotion = {
    listPromotions: async (filters: { code?: string }) => {
      if (promotions === "throws") throw new Error("promotion module unavailable")
      return promotions.filter((p) => p.code === filters.code)
    },
  }
  const w = fakeContainer(
    { customers: over.customers, orders: over.orders, payments: over.payments, fulfillments: over.fulfillments, orderChangeActions: over.orderChangeActions },
    over.notifications,
    { emailLifecycle: lifecycle.service, promotion }
  )
  return { ...w, lifecycle }
}

describe("welcome email (A10)", () => {
  const cfg = config({ provider: "local", production: false })

  describe("the welcome code is re-checked against the promotion at send time", () => {
    const withCode = (promotions: any[] | "throws") => world({ customers: [newCustomer()], settings: { welcome_coupon_code: "WELCOME10" }, promotions })
    const plainWelcome = (w: ReturnType<typeof world>) => {
      expect(w.delivered).toHaveLength(1)
      expect(w.delivered[0].content.text).not.toContain("WELCOME10")
      expect(w.delivered[0].content.text).not.toContain("Unsubscribe:")
      expect(w.delivered[0].content.text).not.toContain("advertisement")
      expect(w.module.createNotifications.mock.calls[0][0].content.headers).toBeUndefined()
    }

    it("prints the code while the promotion is active", async () => {
      const w = withCode([{ id: "p", code: "WELCOME10", status: "active", campaign: null }])
      await handleCustomerCreated(w.container, "cus_new", cfg, NOW)
      expect(w.delivered[0].content.text).toContain("WELCOME10")
    })
    it("skips the code (a plain account welcome) when the promotion was switched to draft", async () => {
      const w = withCode([{ id: "p", code: "WELCOME10", status: "draft", campaign: null }])
      await handleCustomerCreated(w.container, "cus_new", cfg, NOW)
      plainWelcome(w)
    })
    it("skips the code when the promotion no longer exists", async () => {
      const w = withCode([])
      await handleCustomerCreated(w.container, "cus_new", cfg, NOW)
      plainWelcome(w)
    })
    it("skips the code when the promotion's campaign has ended or has not started", async () => {
      const ended = withCode([{ id: "p", code: "WELCOME10", status: "active", campaign: { starts_at: null, ends_at: new Date(NOW - 1000).toISOString() } }])
      await handleCustomerCreated(ended.container, "cus_new", cfg, NOW)
      plainWelcome(ended)
      const early = withCode([{ id: "p", code: "WELCOME10", status: "active", campaign: { starts_at: new Date(NOW + 60_000).toISOString(), ends_at: null } }])
      await handleCustomerCreated(early.container, "cus_new", cfg, NOW)
      plainWelcome(early)
    })
    it("keeps the code inside an open campaign window", async () => {
      const w = withCode([{ id: "p", code: "WELCOME10", status: "active", campaign: { starts_at: new Date(NOW - 60_000).toISOString(), ends_at: new Date(NOW + 60_000).toISOString() } }])
      await handleCustomerCreated(w.container, "cus_new", cfg, NOW)
      expect(w.delivered[0].content.text).toContain("WELCOME10")
    })
    it("cannot confirm the promotion (lookup fails): no code is printed", async () => {
      const w = withCode("throws")
      await handleCustomerCreated(w.container, "cus_new", cfg, NOW)
      plainWelcome(w)
    })
  })

  it("welcomes a new storefront registration once, as an account email without marketing", async () => {
    const w = world({ customers: [newCustomer()] })
    await handleCustomerCreated(w.container, "cus_new", cfg, NOW)
    await handleCustomerCreated(w.container, "cus_new", cfg, NOW)
    expect(w.delivered).toHaveLength(1)
    const mail = w.delivered[0]
    expect(mail.template).toBe("welcome")
    expect(mail.to).toBe("new@example.test")
    expect(mail.idempotency_key).toBe("welcome:cus_new")
    expect(mail.content.subject).toBe("Welcome to Rapid Fire")
    expect(mail.content.text).not.toContain("welcome code")
    expect(mail.content.text).not.toContain("Unsubscribe:")
    expect(w.module.createNotifications.mock.calls[0][0].content.headers).toBeUndefined()
  })

  it("is a promotional email with an unsubscribe footer when a code is set, and honours the suppression list", async () => {
    const w = world({ customers: [newCustomer()], settings: { welcome_coupon_code: "WELCOME10" } })
    await handleCustomerCreated(w.container, "cus_new", cfg, NOW)
    expect(w.delivered).toHaveLength(1)
    expect(w.delivered[0].content.text).toContain("WELCOME10")
    expect(w.delivered[0].content.text).toContain("Unsubscribe: https://")
    expect(w.module.createNotifications.mock.calls[0][0].content.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click")

    const blocked = world({ customers: [newCustomer()], settings: { welcome_coupon_code: "WELCOME10" } })
    const pref = await ensurePreference(blocked.lifecycle.service as never, "new@example.test")
    await unsubscribePreference(blocked.container, pref.id)
    await handleCustomerCreated(blocked.container, "cus_new", cfg, NOW)
    expect(blocked.delivered).toHaveLength(0)
  })

  it("the coupon-less welcome also honours the suppression list", async () => {
    const w = world({ customers: [newCustomer()] })
    const pref = await ensurePreference(w.lifecycle.service as never, "new@example.test")
    await unsubscribePreference(w.container, pref.id)
    await handleCustomerCreated(w.container, "cus_new", cfg, NOW)
    expect(w.delivered).toHaveLength(0)
  })

  it("sends nothing when welcome mail is switched off, for guests, for old customers and for verified imports", async () => {
    const off = world({ customers: [newCustomer()], settings: { welcome_enabled: false } })
    await handleCustomerCreated(off.container, "cus_new", cfg, NOW)
    expect(off.delivered).toHaveLength(0)

    const guest = world({ customers: [newCustomer({ has_account: false })] })
    await handleCustomerCreated(guest.container, "cus_new", cfg, NOW)
    expect(guest.delivered).toHaveLength(0)

    const old = world({ customers: [newCustomer({ created_at: new Date(NOW - 48 * 3_600_000).toISOString() })] })
    await handleCustomerCreated(old.container, "cus_new", cfg, NOW)
    expect(old.delivered).toHaveLength(0)

    // an event replayed from the admin retry can skip the age check
    await handleCustomerCreated(old.container, "cus_new", cfg, NOW, { skipAgeCheck: true })
    expect(old.delivered).toHaveLength(1)

    const imported = world({
      customers: [
        newCustomer({
          metadata: { legacy_user_id: "k57imported" },
          loyalty_account: { id: "loy_1", legacy_user_id: "k57imported", customer_id: "cus_new" },
        }),
      ],
    })
    await handleCustomerCreated(imported.container, "cus_new", cfg, NOW)
    expect(imported.delivered).toHaveLength(0)
  })

  it("a customer who only CLAIMS a legacy id in editable metadata is still welcomed (it is not proof of an import)", async () => {
    const w = world({ customers: [newCustomer({ metadata: { legacy_user_id: "forged" } })] })
    await handleCustomerCreated(w.container, "cus_new", cfg, NOW)
    expect(w.delivered).toHaveLength(1)
  })

  it("renders without a first name", () => {
    const out = renderTemplate(
      { template: WELCOME_TEMPLATE, data: { firstName: null, shopUrl: "https://x.test/us", accountUrl: "https://x.test/us/account", preferencesUrl: "https://x.test/p", couponCode: null, marketing: null } },
      { storefrontUrl: "https://x.test", complianceFooter: "f", supportEmail: null }
    )
    expect(out.text).toContain("Hi,")
  })
})

describe("order delivered (EM5)", () => {
  const fulfillment = { id: "ful_01", delivered_at: "2026-10-12T15:00:00.000Z", order: { id: "order_01TEST" } }

  it("sends once when a fulfilment is marked delivered", async () => {
    const w = world({ orders: [rawOrder()], fulfillments: [fulfillment] })
    await handleDeliveryCreated(w.container, { id: "ful_01" }, config())
    await handleDeliveryCreated(w.container, { id: "ful_01" }, config())
    expect(w.delivered.map((d) => d.content.subject)).toEqual(["Order #1042 was delivered"])
    expect(w.delivered[0].idempotency_key).toBe("order-delivered:ful_01")
  })

  it("names only the package that arrived, and lists nothing it cannot prove", async () => {
    const order = rawOrder()
    const [first, ...others] = order.items as any[]
    const lines = [{ ...first, id: "line_a", quantity: 2, detail: { quantity: 2 } }, ...others]
    const action = { reference: "fulfillment", reference_id: "ful_01", order_id: "order_01TEST", action: "FULFILL_ITEM", applied: true,
      details: { reference_id: "line_a", quantity: 1 } }
    const w = world({ orders: [{ ...order, items: lines }], fulfillments: [{ ...fulfillment, items: [{ line_item_id: "line_a", quantity: 1 }] }],
      orderChangeActions: [action] })
    await handleDeliveryCreated(w.container, { id: "ful_01" }, config())
    expect(w.delivered[0].content.subject).toBe("Part of order #1042 was delivered")
    expect(w.delivered[0].content.text).toContain("In this package\n- 1 x ")
    expect(w.delivered[0].content.html).toContain("Part delivered")
    // The last package completes the order, and unknown contents never turn a part into the whole.
    const counted = (delivered: number) => ({ ...order, items: [{ ...lines[0], detail: { quantity: 2, delivered_quantity: delivered } }] })
    const last = world({ orders: [counted(2)], fulfillments: [{ ...fulfillment, items: [{ line_item_id: "line_a", quantity: 1 }] }], orderChangeActions: [action] })
    await handleDeliveryCreated(last.container, { id: "ful_01" }, config())
    expect(last.delivered[0].content.subject).toBe("Order #1042 was delivered")
    expect(last.delivered[0].content.text).toContain("In this package\n- 1 x ")
    const whole = world({ orders: [counted(1)], fulfillments: [{ ...fulfillment, items: [{ line_item_id: "line_a", quantity: 2 }] }],
      orderChangeActions: [{ ...action, details: { reference_id: "line_a", quantity: 2 } }] })
    await handleDeliveryCreated(whole.container, { id: "ful_01" }, config())
    expect(whole.delivered[0].content.subject).toBe("Order #1042 was delivered")
    const unknown = world({ orders: [counted(1)], fulfillments: [fulfillment] })
    await handleDeliveryCreated(unknown.container, { id: "ful_01" }, config())
    expect(unknown.delivered[0].content.subject).toBe("Part of order #1042 was delivered")
    expect(unknown.delivered[0].content.text).not.toMatch(/In this (order|package)/)
  })

  it("honours no_notification and skips imported orders", async () => {
    const w = world({ orders: [rawOrder()], fulfillments: [fulfillment] })
    await handleDeliveryCreated(w.container, { id: "ful_01", no_notification: true }, config())
    expect(w.delivered).toHaveLength(0)
    const legacy = world({
      orders: [rawOrder({ custom_display_id: "1001", metadata: { legacy_order_id: "k57", legacy_order_number: "1001" } })],
      fulfillments: [fulfillment],
    })
    await handleDeliveryCreated(legacy.container, { id: "ful_01" }, config())
    expect(legacy.delivered).toHaveLength(0)
  })
})

describe("refund issued (EM5)", () => {
  const payment = (refunds: any[], provider = "pp_cashapp_default", captured: unknown = 56.99) => ({
    id: "pay_01",
    currency_code: "usd",
    provider_id: provider,
    captures: [{ id: "cap_1", amount: captured, raw_amount: { value: String(captured), precision: 20 } }],
    refunds,
    payment_collection: { order: { id: "order_01TEST" } },
  })

  it("sends one email per refund, never repeats one, and says a Cash App refund is paid by hand", async () => {
    const refunds = [{ id: "ref_1", amount: { numeric_: 56.99 }, created_by: "user_01" }]
    // Post-credit fixture: the refund workflow adds the refund credit line before payment.refunded is released,
    // so the order total the email sees is already 0 after a full refund.
    const w = world({ orders: [rawOrder({ total: 0 })], payments: [payment(refunds)] })
    await handlePaymentRefunded(w.container, "pay_01", config())
    await handlePaymentRefunded(w.container, "pay_01", config())
    expect(w.delivered).toHaveLength(1)
    expect(w.delivered[0].content.subject).toBe("Refund issued for order #1042")
    expect(w.delivered[0].content.text).toContain("full refund of $56.99")
    expect(w.delivered[0].content.text).toContain("by hand")

    // a second, partial refund later is a second email
    refunds.push({ id: "ref_2", amount: { numeric_: 5 }, created_by: "user_01" })
    await handlePaymentRefunded(w.container, "pay_01", config())
    expect(w.delivered.map((d) => d.idempotency_key)).toEqual(["order-refunded:ref_1", "order-refunded:ref_2"])
  })

  it("a card refund is described as returning to the original method", async () => {
    const w = world({ orders: [rawOrder({ total: 46.99 })], payments: [payment([{ id: "ref_1", amount: 10, created_by: "u" }], "pp_octopay_card")] })
    await handlePaymentRefunded(w.container, "pay_01", config())
    expect(w.delivered[0].content.text).toContain("a partial refund of $10.00")
    expect(w.delivered[0].content.text).toContain("sent back to the payment method you used")
  })

  it("skips refunds recorded by the Convex import, zero amounts and imported orders", async () => {
    const w = world({
      orders: [rawOrder()],
      payments: [payment([{ id: "ref_1", amount: 9, created_by: "convex-import" }, { id: "ref_2", amount: 0, created_by: "u" }])],
    })
    await handlePaymentRefunded(w.container, "pay_01", config())
    expect(w.delivered).toHaveLength(0)
  })

  it("never emails a refund under one cent (a sub-cent settle), but still emails a one-cent refund", async () => {
    const subCent = world({
      orders: [rawOrder({ total: 0.002 })],
      payments: [payment([{ id: "ref_sub", amount: 0.002, created_by: "u" }])],
    })
    await handlePaymentRefunded(subCent.container, "pay_01", config())
    expect(subCent.delivered).toHaveLength(0)

    const oneCent = world({
      orders: [rawOrder()],
      payments: [payment([{ id: "ref_cent", amount: 0.01, created_by: "u" }])],
    })
    await handlePaymentRefunded(oneCent.container, "pay_01", config())
    expect(oneCent.delivered).toHaveLength(1)
    expect(oneCent.delivered[0].content.text).toContain("a partial refund of $0.01")
    expect(oneCent.delivered[0].content.text).not.toContain("full refund")
  })
})

describe("refund issued: full or partial is decided from the payment, not the post-credit order total", () => {
  const pay = (captured: string, refunds: any[]) => ({
    id: "pay_01",
    currency_code: "usd",
    provider_id: "pp_cashapp_default",
    captures: [{ id: "cap_1", amount: Number(captured), raw_amount: { value: captured, precision: 20 } }],
    refunds,
    payment_collection: { order: { id: "order_01TEST" } },
  })
  const ref = (id: string, amount: string, at: string) => ({
    id,
    amount: Number(amount),
    raw_amount: { value: amount, precision: 20 },
    created_by: "user_01",
    created_at: at,
  })

  it("a $56.99 order fully refunded (order total already 0) says full", async () => {
    const w = world({ orders: [rawOrder({ total: 0 })], payments: [pay("56.99", [ref("ref_1", "56.99", "2026-10-11T10:00:00Z")])] })
    await handlePaymentRefunded(w.container, "pay_01", config())
    expect(w.delivered).toHaveLength(1)
    expect(w.delivered[0].content.text).toContain("full refund of $56.99")
  })

  it("$30 of a $50 payment (order total now $20) says partial", async () => {
    const w = world({ orders: [rawOrder({ total: 20 })], payments: [pay("50", [ref("ref_1", "30", "2026-10-11T10:00:00Z")])] })
    await handlePaymentRefunded(w.container, "pay_01", config())
    expect(w.delivered).toHaveLength(1)
    expect(w.delivered[0].content.text).toContain("a partial refund of $30.00")
    expect(w.delivered[0].content.text).not.toContain("full refund")
  })

  it("two partial refunds: the first is partial, the one that empties the payment is full", async () => {
    const refunds: any[] = [ref("ref_1", "20", "2026-10-11T10:00:00Z")]
    const w = world({ orders: [rawOrder({ total: 30 })], payments: [pay("50", refunds)] })
    await handlePaymentRefunded(w.container, "pay_01", config())
    refunds.push(ref("ref_2", "30", "2026-10-11T11:00:00Z"))
    await handlePaymentRefunded(w.container, "pay_01", config())
    expect(w.delivered).toHaveLength(2)
    expect(w.delivered[0].content.text).toContain("a partial refund of $20.00")
    expect(w.delivered[1].content.text).toContain("full refund of $30.00")
  })

  it("the decision for each row uses only the refunds up to that row, whatever order the rows are listed in", async () => {
    const w = world({
      orders: [rawOrder({ total: 0 })],
      payments: [pay("50", [ref("ref_2", "30", "2026-10-11T11:00:00Z"), ref("ref_1", "20", "2026-10-11T10:00:00Z")])],
    })
    await handlePaymentRefunded(w.container, "pay_01", config())
    const byKey = Object.fromEntries(w.delivered.map((d) => [d.idempotency_key, d.content.text]))
    expect(byKey["order-refunded:ref_1"]).toContain("a partial refund of $20.00")
    expect(byKey["order-refunded:ref_2"]).toContain("full refund of $30.00")
  })

  it("a refund entered in whole cents over a sub-cent capture (23.386 refunded as 23.39) says full", async () => {
    const w = world({ orders: [rawOrder({ total: -0.004 })], payments: [pay("23.386", [ref("ref_1", "23.39", "2026-10-11T10:00:00Z")])] })
    await handlePaymentRefunded(w.container, "pay_01", config())
    expect(w.delivered[0].content.text).toContain("full refund of $23.39")
  })

  it("a 0.002 residue settle row still sends nothing", async () => {
    const w = world({
      orders: [rawOrder({ total: 0 })],
      payments: [pay("56.992", [ref("ref_1", "56.99", "2026-10-11T10:00:00Z"), ref("ref_sub", "0.002", "2026-10-11T10:05:00Z")])],
    })
    await handlePaymentRefunded(w.container, "pay_01", config())
    expect(w.delivered.map((d) => d.idempotency_key)).toEqual(["order-refunded:ref_1"])
  })
})

describe("email verification sender (A4, dormant until Medusa's verification is configured)", () => {
  it("emails the verification link once per code and throttles per recipient", async () => {
    const w = world()
    const now = Date.now()
    const data = { entity_id: "New@Example.test", entity_type: "email", code: "CODE-ABC-123", expires_at: new Date(now + 3_600_000).toISOString() }
    await handleVerificationRequested(w.container, data, config(), now)
    await handleVerificationRequested(w.container, data, config(), now)
    expect(w.delivered).toHaveLength(1)
    expect(w.delivered[0].to).toBe("new@example.test")
    expect(w.delivered[0].content.text).toContain("https://shop.example.test/us/verify-account?token=CODE-ABC-123")
    expect(w.delivered[0].content.text).toContain("60 minutes")
    for (const code of ["C2", "C3", "C4", "C5"]) {
      await handleVerificationRequested(w.container, { ...data, code }, config(), now)
    }
    expect(w.delivered).toHaveLength(3)
  })

  it("ignores other entity types and missing codes", async () => {
    const w = world()
    await handleVerificationRequested(w.container, { entity_id: "+15555550100", entity_type: "phone_number", code: "1" }, config(), NOW)
    await handleVerificationRequested(w.container, { entity_id: "a@example.test", entity_type: "email" }, config(), NOW)
    expect(w.delivered).toHaveLength(0)
  })
})

describe("retry of failed sends (EM7)", () => {
  it("a replay re-sends only what failed, once, and a repeat does nothing more", async () => {
    // first attempt: the provider is down
    const failing = fakeNotificationModule({ failWith: "provider down" })
    const w = world({ orders: [rawOrder()], notifications: failing })
    await handleOrderPlaced(w.container, "order_01TEST", config({ staffRecipients: [] }))
    expect([...failing.rows.values()].map((r) => r.status)).toEqual(["failure"])

    // the provider is back: sendEmail moves the failed row off its key and the new attempt is a normal row
    failing.setFailure(undefined)
    await handleOrderPlaced(w.container, "order_01TEST", config({ staffRecipients: [] }))
    await handleOrderPlaced(w.container, "order_01TEST", config({ staffRecipients: [] }))
    expect(failing.delivered).toHaveLength(1)
    const keys = [...failing.rows.keys()]
    expect(keys.some((k) => k.includes(SUPERSEDED_MARKER))).toBe(true)
    expect(failing.rows.get("order-confirmation:order_01TEST")?.status).toBe("success")
  })

  it("only failed rows with a replayable trigger and a resource are retryable; superseded rows are not", () => {
    expect(retryPlan({ status: "failure", trigger_type: "order.placed", resource_id: "order_1", idempotency_key: "k" }).retryable).toBe(true)
    expect(retryPlan({ status: "failure", trigger_type: "customer.created", resource_id: "cus_1", idempotency_key: "k" }).retryable).toBe(true)
    expect(retryPlan({ status: "success", trigger_type: "order.placed", resource_id: "order_1", idempotency_key: "k" }).retryable).toBe(false)
    expect(retryPlan({ status: "failure", trigger_type: "order.placed", resource_id: "order_1", idempotency_key: `k${SUPERSEDED_MARKER}x` })).toMatchObject({ retryable: false })
    expect(retryPlan({ status: "failure", trigger_type: "auth.password_reset", resource_id: "x", idempotency_key: "k" })).toMatchObject({
      retryable: false,
      note: expect.stringContaining("expired"),
    })
    expect(retryPlan({ status: "failure", trigger_type: "abandoned-cart", resource_id: "cart_1", idempotency_key: "k" }).note).toContain("scheduled job")
    expect(retryPlan({ status: "failure", trigger_type: "order.placed", resource_id: null, idempotency_key: "k" }).retryable).toBe(false)
  })

  it("retryNotification refuses unknown ids, rows that did not fail and non-replayable rows", async () => {
    const modules: Record<string, any> = {
      n_ok: { id: "n_ok", status: "success", trigger_type: "order.placed", resource_id: "o" },
      n_reset: { id: "n_reset", status: "failure", trigger_type: "auth.password_reset", resource_id: "x", idempotency_key: "k" },
    }
    const retrieveNotification = jest.fn(async (id: string) => {
      if (!modules[id]) throw new Error("not found")
      return modules[id]
    })
    const container = { resolve: (key: string) => (key === "notification" ? { retrieveNotification, listNotifications: jest.fn() } : undefined) }
    expect(await retryNotification(container as never, "missing", config())).toEqual({ ok: false, reason: "not_found" })
    expect(await retryNotification(container as never, "n_ok", config())).toEqual({ ok: false, reason: "not_failed" })
    expect(await retryNotification(container as never, "n_reset", config())).toMatchObject({ ok: false, reason: "not_retryable" })
  })

  it("a sendEmail failure is idempotent per key and never throws", async () => {
    const failing = fakeNotificationModule({ failWith: "provider down" })
    const w = fakeContainer({}, failing)
    const rendered = { subject: "s", preheader: "", html: "<p>h</p>", text: "t" }
    const out = await sendEmail(w.container, { to: "a@example.test", template: "t", rendered, idempotencyKey: "k1", trigger: "x" }, config())
    expect(out.status).toBe("failed")
  })
})

describe("email log rows", () => {
  it("masks the address and exposes subject, template, status, time and the provider message id, never the body", () => {
    const row = toLogRow({
      id: "noti_1",
      to: "buyer@example.test",
      template: "order-confirmation",
      status: "success",
      created_at: "2026-10-11T03:00:00.000Z",
      external_id: "re_49a3999c",
      trigger_type: "order.placed",
      resource_type: "order",
      resource_id: "order_01TEST",
      idempotency_key: "order-confirmation:order_01TEST",
      data: { subject: "Order #1042 confirmed", text: "SECRET BODY WITH A LINK" },
    })
    expect(row).toMatchObject({
      to: "b***@e***.test",
      template: "order-confirmation",
      subject: "Order #1042 confirmed",
      status: "success",
      provider_message_id: "re_49a3999c",
      retryable: false,
      superseded: false,
    })
    expect(JSON.stringify(row)).not.toContain("buyer")
    expect(JSON.stringify(row)).not.toContain("SECRET BODY")
  })

  it("flags a failed replayable row as retryable and a replaced one as retried history", () => {
    expect(toLogRow({ id: "n", to: "a@example.test", status: "failure", trigger_type: "order.placed", resource_id: "o", idempotency_key: "k", created_at: new Date() }).retryable).toBe(true)
    expect(toLogRow({ id: "n", to: "a@example.test", status: "failure", trigger_type: "order.placed", resource_id: "o", idempotency_key: `k${SUPERSEDED_MARKER}n`, created_at: new Date() })).toMatchObject({ superseded: true, retryable: false })
  })
})
