// Delivery is exercised independently in lib/delivery/__tests__.
jest.mock("../../../lib/delivery/guard", () => ({ assertDeliveryWindow: jest.fn(async () => undefined) }))

import { createAgeVerification } from "../../../lib/age-verification"
import { runCheckoutGuards } from "../../../lib/checkout-validation"
import { ipDigest, rememberCheckoutIp } from "../../../lib/client-ip"
import { DEFAULT_DEALS_FEES_SETTINGS } from "../../../lib/pricing-rules/settings"
import {
  assertCashAppCheckoutAllowed,
  CANCELED_PAYMENT_MESSAGE,
  capViolations,
  countOpenUnpaidCashApp,
  emailDigest,
  hasOtherOpenUnpaidCashApp,
  isOpenUnpaid,
  OPEN_UNPAID_CAP_MESSAGE,
  releaseCashAppAdmission,
  reconcileCashAppAdmissions,
} from "../lib/abuse"
import { memoryCashAppLedger } from "./fake-ledger"

// Invented data only.
type Payment = {
  payment_session_id: string
  captured_at?: string | null
  canceled_at?: string | null
  captures?: Array<{ id: string }>
  payment_collection?: { order?: { id: string; status: string } | null } | null
}

function world(options: { max?: number; clientIp?: string | null } = {}) {
  const { ledger, rows } = memoryCashAppLedger()
  const payments = new Map<string, Payment & { id: string }>()
  const query = {
    graph: jest.fn(async ({ filters }: { entity: string; filters?: Record<string, any> }) => ({
      data: [...payments.values()].filter((p) => (filters?.payment_session_id ?? []).includes(p.payment_session_id)),
    })),
  }
  const paymentModule = {
    listPayments: jest.fn(async (filters: Record<string, any>) =>
      [...payments.values()].filter((p) => (filters.payment_session_id ?? []).includes(p.payment_session_id))
    ),
  }
  const logs: string[] = []
  const deps = {
    ledger,
    query,
    payments: paymentModule,
    logger: { warn: (m: string) => logs.push(m) },
    config: { maxOpenUnpaid: options.max ?? 2 },
    clientIp: options.clientIp ?? null,
    ipDigest,
  }
  let n = 0
  /** An earlier order: ledger row (with buyer keys) + its Medusa payment. */
  const order = async (
    keys: { email?: string; customer?: string; ip?: string },
    payment: Partial<Payment> = {},
    status: "placed" | "captured" | "canceled" = "placed"
  ) => {
    const session = `payses_old_${++n}`
    await ledger.createCashAppPayments({
      reference: `RF-OLD${n}`,
      payment_session_id: session,
      status,
      buyer_email_digest: keys.email ? emailDigest(keys.email) : null,
      customer_id: keys.customer ?? null,
      client_ip_digest: keys.ip ? ipDigest(keys.ip) : null,
    })
    payments.set(session, {
      id: `pay_old_${n}`,
      payment_session_id: session,
      captured_at: null,
      canceled_at: null,
      captures: [],
      payment_collection: { order: { id: `order_old_${n}`, status: "pending" } },
      ...payment,
    })
    return session
  }
  const cart = async (extra: Record<string, unknown> = {}, sessionStatus = "pending") => {
    await ledger.createCashAppPayments({ reference: "RF-NEW1", payment_session_id: "payses_new", status: "pending" })
    return {
      id: "cart_new",
      email: "Buyer@Example.test",
      customer_id: "cus_buyer",
      payment_collection: {
        payment_sessions: [{ id: "payses_new", provider_id: "pp_cashapp_default", status: sessionStatus }],
      },
      ...extra,
    }
  }
  return { ledger, rows, payments, deps, order, cart, logs, query }
}

describe("H1: open unpaid Cash App cap", () => {
  it("refuses the third open unpaid order for the same email (case-insensitive, trimmed)", async () => {
    const w = world()
    await w.order({ email: "buyer@example.test" })
    await w.order({ email: "  BUYER@example.TEST " })
    const cart = await w.cart({ customer_id: null })
    await expect(assertCashAppCheckoutAllowed(cart, w.deps)).rejects.toThrow(OPEN_UNPAID_CAP_MESSAGE)
    expect(w.logs.join("\n")).toMatch(/cap \(2\) reached by email/)
    expect(w.logs.join("\n")).not.toMatch(/example\.test/i)
  })

  it("refuses by customer id, even with another email", async () => {
    const w = world()
    await w.order({ customer: "cus_buyer" })
    await w.order({ customer: "cus_buyer" })
    const cart = await w.cart({ email: "someone-else@example.test" })
    await expect(assertCashAppCheckoutAllowed(cart, w.deps)).rejects.toThrow(OPEN_UNPAID_CAP_MESSAGE)
  })

  it("refuses by client IP, even with another email and customer", async () => {
    const w = world({ clientIp: "203.0.113.7" })
    await w.order({ ip: "203.0.113.7" })
    await w.order({ ip: "203.0.113.7" })
    const cart = await w.cart({ email: "new@example.test", customer_id: "cus_new" })
    await expect(assertCashAppCheckoutAllowed(cart, w.deps)).rejects.toThrow(OPEN_UNPAID_CAP_MESSAGE)
    // Unknown IP (storefront server call): the IP key does not apply.
    const unknown = world({ clientIp: null })
    await unknown.order({ ip: "203.0.113.7" })
    await unknown.order({ ip: "203.0.113.7" })
    await expect(
      assertCashAppCheckoutAllowed(await unknown.cart({ email: "new@example.test", customer_id: "cus_new" }), unknown.deps)
    ).resolves.toBeUndefined()
  })

  it("counts only open unpaid orders: captured, partially captured, canceled payments and canceled orders do not count", async () => {
    const w = world()
    const email = "buyer@example.test"
    await w.order({ email })
    await w.order({ email }, { captured_at: "2026-10-10T00:00:00Z" })
    await w.order({ email }, { captures: [{ id: "capt_partial" }] })
    await w.order({ email }, { canceled_at: "2026-10-10T00:00:00Z" })
    await w.order({ email }, { payment_collection: { order: { id: "order_x", status: "canceled" } } })
    await w.order({ email }, { payment_collection: { order: null } })
    await w.order({ email }, {}, "captured")
    await expect(assertCashAppCheckoutAllowed(await w.cart(), w.deps)).resolves.toBeUndefined()
  })

  it("is off when CASHAPP_MAX_OPEN_UNPAID=0", async () => {
    const w = world({ max: 0 })
    for (let i = 0; i < 5; i++) {
      await w.order({ email: "buyer@example.test" })
    }
    await expect(assertCashAppCheckoutAllowed(await w.cart(), w.deps)).resolves.toBeUndefined()
  })

  it("uses the shared checkout digest without hashing it a second time", async () => {
    const w = world()
    await w.order({ ip: "203.0.113.7" })
    await w.order({ ip: "203.0.113.7" })
    const deps = { ...w.deps, clientIpDigest: ipDigest("203.0.113.7") }
    await expect(assertCashAppCheckoutAllowed(await w.cart({ email: "fresh@example.com", customer_id: null }), deps))
      .rejects.toThrow(OPEN_UNPAID_CAP_MESSAGE)
  })

  it("records who placed the order on the cart's ledger row (digests only)", async () => {
    const w = world({ clientIp: "198.51.100.20" })
    await assertCashAppCheckoutAllowed(await w.cart(), w.deps)
    const row = w.rows.find((r) => r.payment_session_id === "payses_new")!
    expect(row.buyer_email_digest).toBe(emailDigest("buyer@example.test"))
    expect(row.customer_id).toBe("cus_buyer")
    expect(row.client_ip_digest).toBe(ipDigest("198.51.100.20"))
    expect(JSON.stringify(row)).not.toMatch(/example\.test|198\.51/)
  })

  it("never counts the cart's own session (a retried completion)", async () => {
    const w = world()
    await w.order({ email: "buyer@example.test" })
    const cart = await w.cart({}, "authorized")
    // The cart's own row is already "placed" from the first attempt.
    w.rows.find((r) => r.payment_session_id === "payses_new")!.status = "placed"
    w.rows.find((r) => r.payment_session_id === "payses_new")!.buyer_email_digest = emailDigest("buyer@example.test")
    w.payments.set("payses_new", {
      id: "pay_new",
      payment_session_id: "payses_new",
      payment_collection: { order: { id: "order_new", status: "pending" } },
    })
    await expect(assertCashAppCheckoutAllowed(cart, w.deps)).resolves.toBeUndefined()
  })

  it("does nothing for other providers or an already completed cart", async () => {
    const w = world()
    await w.order({ email: "buyer@example.test" })
    await w.order({ email: "buyer@example.test" })
    await expect(
      assertCashAppCheckoutAllowed(
        { id: "cart_c", email: "buyer@example.test", payment_collection: { payment_sessions: [{ id: "ps", provider_id: "pp_crypto_default" }] } },
        w.deps
      )
    ).resolves.toBeUndefined()
    await expect(
      assertCashAppCheckoutAllowed(await w.cart({ completed_at: "2026-10-11T00:00:00Z" }), w.deps)
    ).resolves.toBeUndefined()
  })

  it.each([2, 3, 8])("admits only one of %i overlapping completions into the last unpaid slot", async (concurrent) => {
    const w = world()
    await w.order({ email: "buyer@example.com" })
    const carts = await Promise.all(Array.from({ length: concurrent }, async (_, i) => {
      const id = `race_${i}`
      await w.ledger.createCashAppPayments({ reference: `RF-RACE${i}`, payment_session_id: id, status: "pending" })
      return { id, email: "buyer@example.com", payment_collection: { payment_sessions: [{ id, provider_id: "pp_cashapp_default", status: "pending" }] } }
    }))
    // A legal cross-process schedule: every validate hook finishes before any native order is created.
    // No timeouts or clock assumptions: the barrier fixes the audit's interleaving explicitly.
    const results = await Promise.allSettled(carts.map((c) => assertCashAppCheckoutAllowed(c, w.deps)))
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(concurrent - 1)
    for (const c of carts.filter((_, i) => results[i].status === "fulfilled")) {
      const row = w.rows.find((r) => r.payment_session_id === c.id)!
      await w.ledger.updateCashAppPayments({ id: row.id, status: "placed" })
      w.payments.set(c.id, { id: `pay_${c.id}`, payment_session_id: c.id, payment_collection: { order: { id: `order_${c.id}`, status: "pending" } } })
    }
    const counts = await countOpenUnpaidCashApp(w.deps, { emailDigest: emailDigest("buyer@example.com") })
    // The winning admission becomes an order without being counted twice.
    expect(counts.email).toBe(2)
    await expect(assertCashAppCheckoutAllowed({ ...carts[0], id: "next", payment_collection: { payment_sessions: [{ id: "next", provider_id: "pp_cashapp_default", status: "pending" }] } }, w.deps))
      .rejects.toThrow(OPEN_UNPAID_CAP_MESSAGE)
  })

  it.each(["pending", "authorized"])("does not block a selected card with an unused %s Cash App session", async (status) => {
    const w = world()
    await w.order({ email: "buyer@example.com" })
    await w.order({ email: "buyer@example.com" })
    const c = await w.cart({ email: "buyer@example.com" }, status)
    if (status === "authorized") {
      w.payments.set("payses_new", { id: "pay_new", payment_session_id: "payses_new", canceled_at: "2026-10-11T00:00:00Z" })
    }
    c.payment_collection.payment_sessions.unshift({ id: "payses_card", provider_id: "pp_octopay_native", status: "pending" })
    await expect(assertCashAppCheckoutAllowed(c, w.deps)).resolves.toBeUndefined()
    // Moving Cash App first selects it again, so its canceled-payment and unpaid-cap rules still apply.
    c.payment_collection.payment_sessions.reverse()
    await expect(assertCashAppCheckoutAllowed(c, w.deps)).rejects.toThrow(
      status === "authorized" ? CANCELED_PAYMENT_MESSAGE : OPEN_UNPAID_CAP_MESSAGE
    )
  })

  it("capViolations and isOpenUnpaid", () => {
    expect(capViolations({ email: 2, customer: 1, ip: 3 }, 2)).toEqual(["email", "ip"])
    expect(capViolations({ email: 9, customer: 9, ip: 9 }, 0)).toEqual([])
    expect(isOpenUnpaid({ payment_collection: { order: { id: "o", status: "pending" } } })).toBe(true)
    expect(isOpenUnpaid({ captures: [{ id: "c" }], payment_collection: { order: { id: "o", status: "pending" } } })).toBe(false)
    expect(isOpenUnpaid(undefined)).toBe(false)
  })
})

describe("M2: authorized Cash App session whose payment was canceled", () => {
  it("refuses completion with a clear 'try again' message", async () => {
    const w = world()
    const cart = await w.cart({}, "authorized")
    w.payments.set("payses_new", {
      id: "pay_new",
      payment_session_id: "payses_new",
      canceled_at: "2026-10-11T00:00:00Z",
      payment_collection: null,
    })
    await expect(assertCashAppCheckoutAllowed(cart, w.deps)).rejects.toThrow(CANCELED_PAYMENT_MESSAGE)
    expect(CANCELED_PAYMENT_MESSAGE).toMatch(/try again/)
  })

  it("lets an authorized session with a live payment through", async () => {
    const w = world()
    const cart = await w.cart({}, "authorized")
    w.payments.set("payses_new", { id: "pay_new", payment_session_id: "payses_new", canceled_at: null })
    await expect(assertCashAppCheckoutAllowed(cart, w.deps)).resolves.toBeUndefined()
  })
})

describe("report grace (H1)", () => {
  it("is denied when the email has OTHER open unpaid Cash App orders", async () => {
    const w = world()
    const own = await w.order({ email: "buyer@example.test" })
    const ownRow = w.rows.find((r) => r.payment_session_id === own)!
    expect(
      await hasOtherOpenUnpaidCashApp(w.deps, "BUYER@example.test", { recordId: ownRow.id, sessionId: own })
    ).toBe(false)
    await w.order({ email: "buyer@example.test" })
    expect(
      await hasOtherOpenUnpaidCashApp(w.deps, "buyer@example.test", { recordId: ownRow.id, sessionId: own })
    ).toBe(true)
    expect(await hasOtherOpenUnpaidCashApp(w.deps, null, { recordId: ownRow.id })).toBe(false)
  })
})

// The Deals & fees guard reads its settings from the deals module: all rules OFF, as shipped.
const dealsStub = { getSettings: async () => DEFAULT_DEALS_FEES_SETTINGS }

describe("runCheckoutGuards (the validate hook body)", () => {
  const SECRET = "guards-test-secret"
  const saved = { ...process.env }
  beforeEach(() => {
    process.env = { ...saved, AGE_VERIFICATION_SECRET: SECRET, CASHAPP_MAX_OPEN_UNPAID: "2" }
  })
  afterAll(() => {
    process.env = saved
  })

  it("uses the IP recorded for the cart by the complete middleware", async () => {
    const w = world()
    await w.order({ ip: "203.0.113.9" })
    await w.order({ ip: "203.0.113.9" })
    const cart = {
      ...(await w.cart({ email: "fresh@example.test", customer_id: null })),
      metadata: { age_verification: createAgeVerification("cart_new", "1990-05-17", new Date(), SECRET) },
    }
    const services: Record<string, unknown> = {
      cashAppLedger: w.ledger,
      query: w.query,
      payment: w.deps.payments,
      logger: { warn: () => undefined },
      deals: dealsStub,
    }
    const container = { resolve: (key: string) => services[key] } as never
    await rememberCheckoutIp("cart_new", null)
    await expect(runCheckoutGuards(cart, container)).resolves.toBeUndefined()
    await rememberCheckoutIp("cart_new", "203.0.113.9")
    await expect(runCheckoutGuards(cart, container)).rejects.toThrow(OPEN_UNPAID_CAP_MESSAGE)
  })

  it("stays synchronous (throws at once) for the age check, and skips the Cash App guard for other providers", async () => {
    expect(() =>
      runCheckoutGuards({ id: "cart_x", metadata: {}, payment_collection: { payment_sessions: [{ provider_id: "pp_cashapp_default", id: "ps" }] } }, {
        resolve: () => undefined,
      } as never)
    ).toThrow("Age verification required")
    const cart = {
      id: "cart_y",
      metadata: { age_verification: createAgeVerification("cart_y", "1990-05-17", new Date(), SECRET) },
      payment_collection: { payment_sessions: [{ id: "ps", provider_id: "pp_crypto_default" }] },
    }
    // The other guards (store credit, Deals & fees) read the cart and the settings; a cart with nothing for them passes.
    const others = {
      resolve: (key: string) => (key === "deals" ? dealsStub : { graph: async () => ({ data: [] }) }),
    } as never
    await expect(runCheckoutGuards(cart, others)).resolves.toBeUndefined()
  })
})


describe("durable Cash App admission recovery", () => {
  async function setup() {
    const w = world()
    await w.order({ email: "buyer@example.com" })
    const first = await w.cart({ email: "buyer@example.com", customer_id: null })
    await w.ledger.createCashAppPayments({ reference: "RF-NEXT", payment_session_id: "ps_next", status: "pending" })
    const next = { ...first, id: "cart_next", payment_collection: { payment_sessions: [{ id: "ps_next", provider_id: "pp_cashapp_default", status: "pending" }] } }
    const admission = { cart_id: first.id, token: "attempt_one", workflow_id: "complete-cart", transaction_id: "tx_one" }
    return { ...w, first, next, admission }
  }

  it("persists the last slot before an order exists and survives a fresh dependency instance", async () => {
    const w = await setup()
    await assertCashAppCheckoutAllowed(w.first, { ...w.deps, admission: w.admission })
    await expect(assertCashAppCheckoutAllowed(w.next, { ...w.deps })).rejects.toThrow(OPEN_UNPAID_CAP_MESSAGE)
    expect(w.rows.find((r) => r.payment_session_id === "payses_new")?.checkout_admission).toMatchObject(w.admission)
  })

  it("rollback frees its own slot, but an earlier attempt cannot free a retry's slot", async () => {
    const w = await setup()
    await assertCashAppCheckoutAllowed(w.first, { ...w.deps, admission: w.admission })
    const retry = { ...w.admission, token: "attempt_two", transaction_id: "tx_two" }
    await assertCashAppCheckoutAllowed(w.first, { ...w.deps, admission: retry })
    await releaseCashAppAdmission(w.deps, ["payses_new"], w.admission.token)
    await expect(assertCashAppCheckoutAllowed(w.next, w.deps)).rejects.toThrow(OPEN_UNPAID_CAP_MESSAGE)
    await releaseCashAppAdmission({ ...w.deps, workflowState: async () => "reverted" }, ["payses_new"], retry.token)
    await expect(assertCashAppCheckoutAllowed(w.next, w.deps)).resolves.toBeUndefined()
  })

  it.each([null, "invoking", "compensating", "failed"])("never expires an uncertain %s completion", async (state) => {
    const w = await setup()
    await assertCashAppCheckoutAllowed(w.first, { ...w.deps, admission: w.admission })
    await expect(assertCashAppCheckoutAllowed(w.next, { ...w.deps, workflowState: async () => state }))
      .rejects.toThrow(OPEN_UNPAID_CAP_MESSAGE)
  })

  it("reconciles a confirmed interrupted rollback on the next buyer admission", async () => {
    const w = await setup()
    await assertCashAppCheckoutAllowed(w.first, { ...w.deps, admission: w.admission })
    await expect(assertCashAppCheckoutAllowed(w.next, { ...w.deps, workflowState: async () => "reverted" }))
      .resolves.toBeUndefined()
    expect(w.rows.find((r) => r.payment_session_id === "payses_new")?.checkout_admission).toBeNull()
  })

  it("re-reads native orders after confirming completion so reconciliation cannot free a just-created order", async () => {
    const w = await setup()
    await assertCashAppCheckoutAllowed(w.first, { ...w.deps, admission: w.admission })
    await expect(assertCashAppCheckoutAllowed(w.next, { ...w.deps, workflowState: async () => {
      w.rows.find((r) => r.payment_session_id === "payses_new")!.status = "placed"
      w.payments.set("payses_new", { id: "pay_new", payment_session_id: "payses_new", payment_collection: { order: { id: "order_new", status: "pending" } } })
      return "done"
    } })).rejects.toThrow(OPEN_UNPAID_CAP_MESSAGE)
  })

  it("keeps admission when rollback cannot prove the native order is gone", async () => {
    const w = await setup()
    await assertCashAppCheckoutAllowed(w.first, { ...w.deps, admission: w.admission })
    w.payments.set("payses_new", { id: "pay_new", payment_session_id: "payses_new", payment_collection: { order: { id: "order_new", status: "pending" } } })
    await releaseCashAppAdmission(w.deps, ["payses_new"], w.admission.token)
    expect(w.rows.find((r) => r.payment_session_id === "payses_new")?.checkout_admission).toMatchObject(w.admission)
    w.query.graph.mockRejectedValueOnce(new Error("native read unavailable"))
    await expect(releaseCashAppAdmission(w.deps, ["payses_new"], w.admission.token)).rejects.toThrow("native read unavailable")
    expect(w.rows.find((r) => r.payment_session_id === "payses_new")?.checkout_admission).toMatchObject(w.admission)
  })

  it("refuses admission if cross-process persistence is unavailable", async () => {
    const w = await setup()
    await expect(assertCashAppCheckoutAllowed(w.first, { ...w.deps, ledger: { ...w.ledger, withCashAppAdmissionLock: undefined } }))
      .rejects.toThrow(/admission is unavailable/)
  })

  it("reads past stale rows rather than letting historical payments hide unpaid orders", async () => {
    const w = world()
    await w.order({ email: "buyer@example.com" })
    await w.order({ email: "buyer@example.com" })
    for (let i = 0; i < 60; i++) await w.order({ email: "buyer@example.com" }, { captured_at: "2026-10-10T00:00:00Z" })
    await expect(assertCashAppCheckoutAllowed(await w.cart({ email: "buyer@example.com" }), w.deps))
      .rejects.toThrow(OPEN_UNPAID_CAP_MESSAGE)
  })
})


it.each(["email", "customer", "ip"])("reserves the final slot independently by buyer %s", async (key) => {
  const w = world({ clientIp: key === "ip" ? "203.0.113.9" : null })
  await w.order({
    ...(key === "email" ? { email: "shared@example.com" } : {}),
    ...(key === "customer" ? { customer: "cus_shared" } : {}),
    ...(key === "ip" ? { ip: "203.0.113.9" } : {}),
  })
  const carts = await Promise.all([0, 1, 2].map(async (i) => {
    const id = `buyer_key_${i}`
    await w.ledger.createCashAppPayments({ reference: `RF-KEY${i}`, payment_session_id: id, status: "pending" })
    return { id, email: key === "email" ? "shared@example.com" : `buyer${i}@example.com`,
      customer_id: key === "customer" ? "cus_shared" : `cus_${i}`,
      payment_collection: { payment_sessions: [{ id, provider_id: "pp_cashapp_default", status: "pending" }] } }
  }))
  const results = await Promise.allSettled(carts.map((cart) => assertCashAppCheckoutAllowed(cart, w.deps)))
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
  expect(results.filter((r) => r.status === "rejected")).toHaveLength(2)
})

it("a later checkout validation failure releases the admission made earlier in that same hook", async () => {
  const w = world()
  const previousSecret = process.env.AGE_VERIFICATION_SECRET
  process.env.AGE_VERIFICATION_SECRET = "rollback-validation-secret"
  try {
    const cart = { ...(await w.cart()), metadata: {
      age_verification: createAgeVerification("cart_new", "1990-05-17", new Date(), "rollback-validation-secret"),
    } }
    jest.requireMock("../../../lib/delivery/guard").assertDeliveryWindow.mockRejectedValueOnce(new Error("delivery validation failed"))
    const services: Record<string, unknown> = { cashAppLedger: w.ledger, query: w.query, payment: w.deps.payments, deals: dealsStub }
    await expect(runCheckoutGuards(cart, { resolve: (key: string) => services[key] } as never))
      .rejects.toThrow("delivery validation failed")
    expect(w.rows.find((r) => r.payment_session_id === "payses_new")?.checkout_admission).toBeNull()
  } finally {
    if (previousSecret === undefined) delete process.env.AGE_VERIFICATION_SECRET
    else process.env.AGE_VERIFICATION_SECRET = previousSecret
  }
})


it("the scheduled recovery pages every terminal admission without skipping rows it clears", async () => {
  const w = world()
  for (let i = 0; i < 112; i++) await w.ledger.createCashAppPayments({
    reference: `RF-RECOVERY${i}`, payment_session_id: `ps_recovery_${i}`, status: "pending",
    checkout_admission: { cart_id: `cart_${i}`, token: `attempt_${i}`, workflow_id: "complete-cart", transaction_id: `tx_${i}` },
  })
  await reconcileCashAppAdmissions({ ...w.deps, workflowState: async () => "reverted" })
  expect(w.rows.filter((r) => r.checkout_admission)).toEqual([])
})

it("a confirmed rollback lets the original cart change buyer keys before retrying", async () => {
  const w = world()
  const cart = await w.cart({ email: "first@example.com", customer_id: null })
  await assertCashAppCheckoutAllowed(cart, { ...w.deps, admission: {
    cart_id: cart.id, token: "first_attempt", workflow_id: "complete-cart", transaction_id: "tx_first",
  } })
  await expect(assertCashAppCheckoutAllowed({ ...cart, email: "second@example.com" }, {
    ...w.deps, workflowState: async () => "reverted",
  })).resolves.toBeUndefined()
  expect(w.rows[0].buyer_email_digest).toBe(emailDigest("second@example.com"))
})


it("a replacement payment session reuses the original cart's durable slot and rollback frees both markers", async () => {
  const w = world()
  await w.order({ email: "buyer@example.com" })
  const original = await w.cart({ email: "buyer@example.com", customer_id: null })
  await assertCashAppCheckoutAllowed(original, { ...w.deps, admission: {
    cart_id: original.id, token: "interrupted_attempt", workflow_id: "complete-cart", transaction_id: "tx_interrupted",
  } })
  await w.ledger.createCashAppPayments({ reference: "RF-REPLACED", payment_session_id: "ps_replaced", status: "pending" })
  const replacement = { ...original, payment_collection: { payment_sessions: [{ id: "ps_replaced", provider_id: "pp_cashapp_default", status: "pending" }] } }
  await assertCashAppCheckoutAllowed(replacement, { ...w.deps, admission: {
    cart_id: original.id, token: "replacement_attempt", workflow_id: "complete-cart", transaction_id: "tx_replacement",
  } })
  expect(w.rows.filter((r) => r.checkout_admission?.token === "replacement_attempt")).toHaveLength(2)
  await releaseCashAppAdmission({ ...w.deps, workflowState: async () => "reverted" }, ["ps_replaced"], "replacement_attempt")
  expect(w.rows.filter((r) => r.checkout_admission)).toEqual([])
})


it("counts replaced sessions once when completion finishes between their reconciliation reads", async () => {
  const w = world()
  const original = await w.cart({ email: "buyer@example.com", customer_id: null })
  await assertCashAppCheckoutAllowed(original, { ...w.deps, admission: {
    cart_id: original.id, token: "interrupted_attempt", workflow_id: "complete-cart", transaction_id: "tx_interrupted",
  } })
  await w.ledger.createCashAppPayments({ reference: "RF-REPLACED", payment_session_id: "ps_replaced", status: "pending" })
  const replacement = { ...original, payment_collection: { payment_sessions: [{ id: "ps_replaced", provider_id: "pp_cashapp_default", status: "pending" }] } }
  await assertCashAppCheckoutAllowed(replacement, { ...w.deps, admission: {
    cart_id: original.id, token: "replacement_attempt", workflow_id: "complete-cart", transaction_id: "tx_replacement",
  } })
  await w.ledger.createCashAppPayments({ reference: "RF-NEXT", payment_session_id: "ps_next", status: "pending" })
  const next = { ...original, id: "cart_next", payment_collection: { payment_sessions: [{ id: "ps_next", provider_id: "pp_cashapp_default", status: "pending" }] } }
  let replacementReads = 0
  const completing = { ...w.deps, workflowState: async (_workflow: string, transaction: string) => {
    if (transaction === "tx_interrupted") return "reverted"
    replacementReads++
    // The first read sees the active workflow. It finishes before any later read.
    await w.ledger.updateCashAppPayments({ id: w.rows.find((r) => r.payment_session_id === "ps_replaced")!.id, status: "placed" })
    w.payments.set("ps_replaced", { id: "pay_replaced", payment_session_id: "ps_replaced", payment_collection: { order: { id: "order_replaced", status: "pending" } } })
    return replacementReads === 1 ? "invoking" : "done"
  } }
  await expect(assertCashAppCheckoutAllowed(next, completing)).resolves.toBeUndefined()
  // The replacement order and the newly admitted cart fill both slots.
  expect(await countOpenUnpaidCashApp({ ...w.deps, workflowState: async () => "done" }, {
    emailDigest: emailDigest("buyer@example.com"),
  }, { includeAdmissions: true })).toEqual({ email: 2, customer: 0, ip: 0 })
})

it("a retry rollback cannot free the slot while an earlier completion may still create its order", async () => {
  const w = world()
  await w.order({ email: "buyer@example.com" })
  const original = await w.cart({ email: "buyer@example.com", customer_id: null })
  await assertCashAppCheckoutAllowed(original, { ...w.deps, admission: {
    cart_id: original.id, token: "first_active", workflow_id: "complete-cart", transaction_id: "tx_active",
  } })
  await assertCashAppCheckoutAllowed(original, { ...w.deps, admission: {
    cart_id: original.id, token: "retry_rolled_back", workflow_id: "complete-cart", transaction_id: "tx_retry",
  } })
  const recovering = { ...w.deps, workflowState: async (_workflow: string, transaction: string) => transaction === "tx_active" ? "invoking" : "reverted" }
  await releaseCashAppAdmission(recovering, ["payses_new"], "retry_rolled_back")
  await reconcileCashAppAdmissions(recovering)
  expect(w.rows.find((r) => r.payment_session_id === "payses_new")?.checkout_admission).toBeTruthy()
  await w.ledger.createCashAppPayments({ reference: "RF-AFTER-RETRY", payment_session_id: "ps_after_retry", status: "pending" })
  const next = { ...original, id: "cart_after_retry", payment_collection: { payment_sessions: [{ id: "ps_after_retry", provider_id: "pp_cashapp_default", status: "pending" }] } }
  await expect(assertCashAppCheckoutAllowed(next, recovering)).rejects.toThrow(OPEN_UNPAID_CAP_MESSAGE)
  await reconcileCashAppAdmissions({ ...w.deps, workflowState: async () => "reverted" })
  await expect(assertCashAppCheckoutAllowed(next, w.deps)).resolves.toBeUndefined()
})

it.each(["done", "reverted"])("remembers retry B as %s after its native execution expires before A settles", async (terminal) => {
  const w = world()
  await w.order({ email: "buyer@example.com" })
  const original = await w.cart({ email: "buyer@example.com", customer_id: null })
  for (const attempt of ["a", "b"]) await assertCashAppCheckoutAllowed(original, {
    ...w.deps, admission: { cart_id: original.id, token: attempt, workflow_id: "complete-cart", transaction_id: `tx_${attempt}` },
  })
  const states = new Map<string, string>([["tx_a", "invoking"], ["tx_b", terminal]])
  const recovering = { ...w.deps, workflowState: async (_workflow: string, transaction: string) => states.get(transaction) ?? null }
  await releaseCashAppAdmission(recovering, ["payses_new"], "b")
  await reconcileCashAppAdmissions(recovering)
  expect(w.rows.find((r) => r.payment_session_id === "payses_new")?.checkout_admission).toBeTruthy()
  await w.ledger.createCashAppPayments({ reference: "RF-AFTER-EXPIRY", payment_session_id: "ps_after_expiry", status: "pending" })
  const next = { ...original, id: "cart_after_expiry", payment_collection: { payment_sessions: [
    { id: "ps_after_expiry", provider_id: "pp_cashapp_default", status: "pending" },
  ] } }
  await expect(assertCashAppCheckoutAllowed(next, recovering)).rejects.toThrow(OPEN_UNPAID_CAP_MESSAGE)
  // Native retention removes B. Unknown A must still occupy the slot.
  states.delete("tx_b")
  states.delete("tx_a")
  await reconcileCashAppAdmissions(recovering)
  expect(w.rows.find((r) => r.payment_session_id === "payses_new")?.checkout_admission).toBeTruthy()
  states.set("tx_a", "reverted")
  await reconcileCashAppAdmissions(recovering)
  await expect(assertCashAppCheckoutAllowed(next, recovering)).resolves.toBeUndefined()
  expect(w.rows.find((r) => r.payment_session_id === "payses_new")?.checkout_admission).toBeNull()
})

it("records a terminal predecessor even when the current attempt remains active", async () => {
  const w = world()
  const original = await w.cart({ email: "buyer@example.com", customer_id: null })
  for (const attempt of ["a", "b"]) await assertCashAppCheckoutAllowed(original, {
    ...w.deps, admission: { cart_id: original.id, token: attempt, workflow_id: "complete-cart", transaction_id: `tx_${attempt}` },
  })
  const states = new Map<string, string>([["tx_a", "reverted"], ["tx_b", "invoking"]])
  const recovering = { ...w.deps, workflowState: async (_workflow: string, transaction: string) => states.get(transaction) ?? null }
  await reconcileCashAppAdmissions(recovering)
  expect(w.rows[0].checkout_admission).toBeTruthy()
  states.delete("tx_a")
  states.set("tx_b", "reverted")
  await reconcileCashAppAdmissions(recovering)
  expect(w.rows[0].checkout_admission).toBeNull()
})
