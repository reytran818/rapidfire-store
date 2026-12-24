// A crypto checkout that fails AFTER the payment session was authorized.
// completeCartWorkflow's authorizePaymentSessionStep compensation calls
// paymentModule.cancelPayment, which used to set `canceled_at` on the payment
// while the session stayed authorized; the retry (authorizePaymentSession
// returns the existing payment of an authorized session) then placed an order
// holding a canceled, uncapturable payment although the customer had paid.
// Fix: the provider refuses to cancel a crypto payment (core catches and logs
// it, so the payment stays usable), and the re-check job flags any order that
// still ends up with a canceled crypto payment and alerts staff once.
// Invented data only.
import { PaymentSessionStatus } from "@medusajs/framework/utils"
import type { CancelPaymentInput, CancelPaymentOutput } from "@medusajs/framework/types"
import {
  CanceledPaymentOrder,
  CANCELED_PAYMENT_ORDER_CODE,
  RecheckDeps,
  RecheckSession,
  runRecheck,
  STAFF_ACTION_PREFIX,
  StaffActionPayload,
  staffActionFor,
  transferOf,
} from "../lib/recheck"
import { claimFor, CryptoSessionData } from "../lib/session"
import { signVerification } from "../lib/signature"
import type { SessionStateRow } from "../lib/state"
import { toOrderCryptoView, toStaffActionView } from "../lib/staff-view"
import CryptoPaymentProviderService, { CRYPTO_CANCEL_REFUSED_MESSAGE } from "../service"
import { memorySlots, memoryStates } from "../testing/memory-ledgers"
import {
  CartRow,
  completeCartDouble,
  keyedLock,
  paymentModuleDouble,
} from "../testing/payment-module-double"

const WALLET = "0x1111111111111111111111111111111111111111"
const HASH = "0x" + "ef".repeat(32)
const SECRET = "unit-test-secret"
const NOW = Date.parse("2026-10-11T12:00:00Z")
const MIN = 60_000

const savedEnv: Record<string, string | undefined> = {}
const ENV_KEYS = ["CRYPTO_PAYMENTS_ENABLED", "JWT_SECRET", "CRYPTO_SIGNING_SECRET", "ETHERSCAN_API_KEY", "CRYPTO_WALLET_POLYGON"]
beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key]
  }
  process.env.CRYPTO_PAYMENTS_ENABLED = "true"
  delete process.env.CRYPTO_SIGNING_SECRET
  process.env.JWT_SECRET = SECRET
  process.env.ETHERSCAN_API_KEY = "k"
  process.env.CRYPTO_WALLET_POLYGON = WALLET
})
afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
})

function makeProvider(logs: string[] = []) {
  return new CryptoPaymentProviderService(
    {
      logger: {
        error: (m: string) => logs.push(m),
        warn: (m: string) => logs.push(m),
        info: () => undefined,
      } as never,
      cryptoQuoteDeps: { slots: memorySlots().ledger, collectionOf: async () => "paycol_1" },
    } as never,
    {}
  )
}

/** The provider as it was before the fix: cancelPayment always succeeded. */
class OldCancelProvider extends CryptoPaymentProviderService {
  async cancelPayment(input: CancelPaymentInput): Promise<CancelPaymentOutput> {
    return { data: input.data }
  }
}

/** A quote from the real provider, then verified as the submit-tx workflow would (signed, confirmed). */
async function verifiedSessionData(
  provider: CryptoPaymentProviderService,
  sessionId: string,
  clientData: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  const created = await provider.initiatePayment({
    amount: 25,
    currency_code: "usd",
    data: { ...clientData, session_id: sessionId },
    context: { idempotency_key: sessionId },
  } as never)
  // Medusa stores { ...client data, ...provider data } for a new session.
  const stored = { ...clientData, ...created.data } as unknown as CryptoSessionData
  stored.tx = {
    hash: HASH,
    chain: "polygon",
    status: "confirmed",
    confirmations: 70,
    required: 64,
    received: stored.amount,
  }
  stored.verification = {
    signature: signVerification(SECRET, claimFor(stored, HASH)),
    verified_at: new Date(NOW).toISOString(),
  }
  return stored as unknown as Record<string, unknown>
}

async function scenario(provider: CryptoPaymentProviderService, failures = 1) {
  const logs: string[] = []
  const payments = paymentModuleDouble(provider, () => new Date(NOW))
  payments.addSession({
    id: "payses_1",
    payment_collection_id: "paycol_1",
    data: await verifiedSessionData(provider, "payses_1"),
  })
  const carts = new Map<string, CartRow>([
    ["cart_1", { id: "cart_1", payment_collection_id: "paycol_1", completed_at: null }],
  ])
  let failuresLeft = failures
  const checkout = completeCartDouble({
    payments,
    carts,
    sessionOf: () => "payses_1",
    lock: keyedLock(),
    failAfterAuthorize: () => failuresLeft-- > 0,
    log: (m) => logs.push(m),
  })
  return { payments, carts, checkout, logs }
}

describe("completion fails after the crypto session was authorized, then the cart is completed again", () => {
  it("reproduces the bug with a provider whose cancelPayment succeeds: the order holds a canceled payment", async () => {
    const t = await scenario(
      new OldCancelProvider(
        { cryptoQuoteDeps: { slots: memorySlots().ledger, collectionOf: async () => "paycol_1" } } as never,
        {}
      )
    )
    await expect(t.checkout.complete("cart_1")).rejects.toThrow("addOrderTransactionStep failed")
    const session = t.payments.sessions.get("payses_1")!
    const payment = t.payments.paymentOfSession("payses_1")!
    // Compensation: payment canceled, session still authorized, no order.
    expect(payment.canceled_at).not.toBeNull()
    expect(session.status).toBe(PaymentSessionStatus.AUTHORIZED)
    expect(session.authorized_at).not.toBeNull()
    expect(t.checkout.orders.size).toBe(0)

    // Retry (customer return page or the re-check job): authorize short-circuits.
    const orderId = await t.checkout.complete("cart_1")
    expect(t.checkout.orders.get(orderId)).toBeDefined()
    expect(t.payments.payments.size).toBe(1)
    expect(t.payments.paymentOfSession("payses_1")!.canceled_at).not.toBeNull()
    await expect(t.payments.capturePayment(payment.id)).rejects.toThrow("has been canceled")
  })

  it("with the fix the payment is never canceled, so the retry places an order with a capturable payment", async () => {
    const providerLogs: string[] = []
    const t = await scenario(makeProvider(providerLogs))
    await expect(t.checkout.complete("cart_1")).rejects.toThrow("addOrderTransactionStep failed")
    const payment = t.payments.paymentOfSession("payses_1")!
    expect(payment.canceled_at).toBeNull()
    expect(t.checkout.orders.size).toBe(0)
    // Core caught the refusal and logged it, as authorizePaymentSessionStep does.
    expect(t.logs.join("\n")).toContain(`Error was thrown trying to cancel payment - ${payment.id}`)
    expect(t.logs.join("\n")).toContain(CRYPTO_CANCEL_REFUSED_MESSAGE)
    expect(providerLogs.join("\n")).toMatch(/refused to cancel crypto payment pay_1/)

    const orderId = await t.checkout.complete("cart_1")
    expect(t.checkout.orders.get(orderId)?.payment_collection_id).toBe("paycol_1")
    expect(t.payments.payments.size).toBe(1)
    const captured = await t.payments.capturePayment(payment.id)
    expect(captured.captured_at).not.toBeNull()
    expect(captured.canceled_at).toBeNull()
  })

  it("survives several failed attempts in a row and still ends with one usable payment", async () => {
    const t = await scenario(makeProvider(), 3)
    for (let i = 0; i < 3; i++) {
      await expect(t.checkout.complete("cart_1")).rejects.toThrow()
    }
    const orderId = await t.checkout.complete("cart_1")
    expect([...t.checkout.orders.keys()]).toEqual([orderId])
    expect(t.payments.payments.size).toBe(1)
    expect(t.payments.paymentOfSession("payses_1")!.canceled_at).toBeNull()
  })
})

describe("cancelPayment of the crypto provider", () => {
  it("refuses a stored payment that holds a received transfer", async () => {
    const provider = makeProvider()
    const data = await verifiedSessionData(provider, "payses_1")
    await expect(provider.cancelPayment({ data, context: { idempotency_key: "pay_1" } } as never)).rejects.toThrow(
      CRYPTO_CANCEL_REFUSED_MESSAGE
    )
  })

  it("is a no-op when the payment module rolls back its own authorize write (no payment id)", async () => {
    // PaymentModuleService.authorizePaymentSession calls the provider with
    // idempotency_key = payment?.id, which is undefined there.
    const provider = makeProvider()
    const data = await verifiedSessionData(provider, "payses_1")
    await expect(provider.cancelPayment({ data, context: {} } as never)).resolves.toEqual({ data })
  })

  it("is a no-op for data without a transfer", async () => {
    const provider = makeProvider()
    await expect(
      provider.cancelPayment({ data: { chain: "polygon" }, context: { idempotency_key: "pay_1" } } as never)
    ).resolves.toEqual({ data: { chain: "polygon" } })
  })

  it("staff order cancellation still goes through (cancelPaymentStep only logs), the payment stays open", async () => {
    const t = await scenario(makeProvider(), 0)
    const orderId = await t.checkout.complete("cart_1")
    const payment = t.payments.paymentOfSession("payses_1")!
    // cancel-order.js -> cancelPaymentStep: paymentModule.cancelPayment(id).catch(log)
    const errors: string[] = []
    await t.payments.cancelPayment(payment.id).catch((e) => errors.push(`${e}`))
    expect(errors).toHaveLength(1)
    expect(payment.canceled_at).toBeNull()
    expect(orderId).toBeDefined()
  })
})

describe("completing the SAME cart twice at once (customer return page + re-check job)", () => {
  // completeCartWorkflow starts with acquireLockStep({ key: cart id, timeout: 30 s,
  // ttl: 2 min }) and, inside the lock, returns the order linked in order_cart
  // when there is one. Production uses the Redis locking provider (REDIS_URL is
  // required with NODE_ENV=production in medusa-config.ts), so the lock holds
  // across the server and worker processes.
  it("produces exactly one order and one payment with the cart lock", async () => {
    const t = await scenario(makeProvider(), 0)
    const [a, b] = await Promise.all([t.checkout.complete("cart_1"), t.checkout.complete("cart_1")])
    expect(a).toBe(b)
    expect(t.checkout.orders.size).toBe(1)
    expect(t.payments.payments.size).toBe(1)
  })

  it("would create two orders without it (what the lock prevents)", async () => {
    const provider = makeProvider()
    const payments = paymentModuleDouble(provider, () => new Date(NOW))
    payments.addSession({
      id: "payses_1",
      payment_collection_id: "paycol_1",
      data: await verifiedSessionData(provider, "payses_1"),
    })
    const checkout = completeCartDouble({
      payments,
      carts: new Map([["cart_1", { id: "cart_1", payment_collection_id: "paycol_1", completed_at: null }]]),
      sessionOf: () => "payses_1",
      lock: null,
    })
    await Promise.all([checkout.complete("cart_1"), checkout.complete("cart_1")])
    expect(checkout.orders.size).toBe(2)
  })

  it("a concurrent retry after a failed first attempt still yields one order with a usable payment", async () => {
    const t = await scenario(makeProvider(), 1)
    const results = await Promise.allSettled([t.checkout.complete("cart_1"), t.checkout.complete("cart_1")])
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"])
    expect(t.checkout.orders.size).toBe(1)
    expect(t.payments.paymentOfSession("payses_1")!.canceled_at).toBeNull()
  })
})

describe("re-check job: orders placed with a canceled crypto payment", () => {
  function jobSetup(opts: { payment?: { id: string; canceled_at: string | null } } = {}) {
    const states = memoryStates()
    const sessions = new Map<string, RecheckSession>()
    const emitted: StaffActionPayload[] = []
    const logs = { info: [] as string[], warn: [] as string[], error: [] as string[] }
    const canceledOrders: CanceledPaymentOrder[] = []
    const completeCart = jest.fn(async (cartId: string) => `order_for_${cartId}`)
    const deps: RecheckDeps = {
      listStates: async (statuses) => states.rows.filter((r) => statuses.includes(r.status)),
      sessionsByIds: async (ids) =>
        new Map(ids.filter((id) => sessions.has(id)).map((id) => [id, { ...sessions.get(id)! }])),
      cartsByCollection: async (ids) => new Map(ids.map((id) => [id, { id: `cart_for_${id}` }])),
      verifyTx: async () => "awaiting",
      completeCart,
      updateState: async (id, patch) => {
        await states.ledger.updateCryptoSessionStates({ id, ...patch })
      },
      isVerified: (data) => data.verified === true,
      emitStaffAction: async (payload) => void emitted.push(payload),
      paymentOfSession: async () => opts.payment ?? null,
      listCanceledPaymentOrders: async () => canceledOrders,
      findState: async (id) => states.byId(id) ?? null,
      createState: (id, patch) => states.ledger.createCryptoSessionStates({ payment_session_id: id, ...patch }),
      logger: {
        info: (m) => logs.info.push(m),
        warn: (m) => logs.warn.push(m),
        error: (m) => logs.error.push(m),
      },
      now: NOW,
      maxAttempts: 5,
    }
    const add = async (id: string, status: SessionStateRow["status"], extra: Partial<SessionStateRow> = {}) => {
      sessions.set(id, { id, payment_collection_id: `pc_${id}`, data: { verified: true } })
      await states.ledger.createCryptoSessionStates({
        payment_session_id: id,
        payment_collection_id: `pc_${id}`,
        cart_id: `cart_${id}`,
        chain: "polygon",
        tx_hash: HASH,
        amount: "25004217",
        status,
        first_submitted_at: new Date(NOW - 10 * MIN).toISOString(),
        ...extra,
      })
    }
    return { deps, states, sessions, emitted, logs, canceledOrders, completeCart, add }
  }

  it("flags an order the job placed with a canceled payment and alerts staff with the order id", async () => {
    const t = jobSetup({ payment: { id: "pay_9", canceled_at: new Date(NOW - MIN).toISOString() } })
    await t.add("ps_1", "verified")
    const summary = await runRecheck(t.deps)
    expect(t.completeCart).toHaveBeenCalledWith("cart_for_pc_ps_1")
    expect(summary.completed).toEqual([])
    expect(summary.canceledPaymentOrders).toEqual(["ps_1"])
    expect(t.states.byId("ps_1")).toMatchObject({ status: "flagged" })
    expect(t.states.byId("ps_1")?.last_error).toMatch(new RegExp(`^${CANCELED_PAYMENT_ORDER_CODE}: order order_for_cart_for_pc_ps_1 `))
    expect(t.logs.error[0]).toMatch(new RegExp(`^${STAFF_ACTION_PREFIX}: order order_for_cart_for_pc_ps_1`))
    expect(t.emitted).toEqual([
      {
        kind: "paid_order_canceled_payment",
        payment_session_id: "ps_1",
        cart_id: "cart_ps_1",
        order_id: "order_for_cart_for_pc_ps_1",
        reason: expect.stringContaining("pay_9"),
      },
    ])
  })

  it("marks the row completed when the order's payment is usable", async () => {
    const t = jobSetup({ payment: { id: "pay_9", canceled_at: null } })
    await t.add("ps_1", "verified")
    await runRecheck(t.deps)
    expect(t.states.byId("ps_1")?.status).toBe("completed")
    expect(t.emitted).toEqual([])
  })

  it("the periodic scan flags an order completed by the customer, and alerts exactly once", async () => {
    const t = jobSetup()
    await t.add("ps_1", "completed")
    t.canceledOrders.push({
      payment_id: "pay_1",
      payment_session_id: "ps_1",
      payment_collection_id: "pc_ps_1",
      order_id: "order_1",
    })
    for (let run = 0; run < 3; run++) {
      await runRecheck(t.deps)
    }
    expect(t.emitted).toHaveLength(1)
    expect(t.emitted[0]).toMatchObject({ kind: "paid_order_canceled_payment", order_id: "order_1" })
    expect(t.logs.error.filter((m) => m.startsWith(STAFF_ACTION_PREFIX))).toHaveLength(1)
    expect(t.states.byId("ps_1")?.alerted_at).toBe(new Date(NOW).toISOString())
  })

  it("a row that already alerted for a failed completion alerts once more, for the order", async () => {
    const t = jobSetup()
    await t.add("ps_1", "flagged", {
      last_error: "completing cart cart_ps_1 failed 5 time(s)",
      alerted_at: new Date(NOW - 60 * MIN).toISOString(),
    })
    t.canceledOrders.push({
      payment_id: "pay_1",
      payment_session_id: "ps_1",
      payment_collection_id: "pc_ps_1",
      order_id: "order_1",
    })
    await runRecheck(t.deps)
    await runRecheck(t.deps)
    expect(t.emitted.map((e) => e.kind)).toEqual(["paid_order_canceled_payment"])
  })

  it("creates the row when the session has none, so the alert still goes out", async () => {
    const t = jobSetup()
    t.canceledOrders.push({
      payment_id: "pay_1",
      payment_session_id: "ps_untracked",
      payment_collection_id: "pc_x",
      order_id: "order_x",
      cart_id: "cart_x",
      ...transferOf({ chain: "polygon", amount: "25004217", tx: { hash: HASH } }),
    })
    await runRecheck(t.deps)
    await runRecheck(t.deps)
    expect(t.states.byId("ps_untracked")).toMatchObject({
      status: "flagged",
      payment_collection_id: "pc_x",
      cart_id: "cart_x",
      chain: "polygon",
      tx_hash: HASH,
      amount: "25004217",
    })
    expect(t.emitted).toHaveLength(1)
    expect(t.emitted[0]).toMatchObject({ order_id: "order_x", cart_id: "cart_x" })
    expect(t.emitted[0].reason).toContain(`polygon transaction ${HASH}, amount 25004217`)
  })

  it("staffActionFor reads the order id back from the row", () => {
    const row = {
      payment_session_id: "ps",
      cart_id: "cart_1",
      status: "flagged",
      last_error: `${CANCELED_PAYMENT_ORDER_CODE}: order order_01ABC was placed with crypto payment pay_1, ...`,
    } as unknown as SessionStateRow
    expect(staffActionFor(row)).toMatchObject({ kind: "paid_order_canceled_payment", order_id: "order_01ABC" })
  })
})

describe("server-owned display fields (read by order emails)", () => {
  it("are written by the provider on create, over anything the client sent", async () => {
    const provider = makeProvider()
    const clientData = { reference: "Send to 0xattacker", amount_display: "1", payment_notes: ["pay later"] }
    const created = await provider.initiatePayment({
      amount: 25,
      currency_code: "usd",
      data: { ...clientData, session_id: "payses_1" },
      context: { idempotency_key: "payses_1" },
    } as never)
    const stored = { ...clientData, ...created.data } as Record<string, unknown>
    expect(stored.reference).toBeNull()
    // 25 USDC plus a random 1-9999 micro-unit dust; formatting trims trailing zeros,
    // so check the value range rather than a fixed digit count.
    expect(stored.amount_display).toMatch(/^25\.\d{1,6}$/)
    const shown = Number(stored.amount_display)
    expect(shown).toBeGreaterThan(25)
    expect(shown).toBeLessThan(25.01)
    expect(stored.amount_display).not.toBe(clientData.amount_display)
    expect(stored.payment_notes).toEqual(expect.arrayContaining([expect.stringMatching(/^Send exactly the amount/)]))
  })

  it("are re-derived from the quote on update and on authorization", async () => {
    const provider = makeProvider()
    const data = await verifiedSessionData(provider, "payses_1")
    const stale = { ...data, amount_display: "999", payment_notes: undefined, reference: "x" }
    const updated = await provider.updatePayment({
      data: stale,
      amount: 25,
      currency_code: "usd",
      context: { idempotency_key: "payses_1" },
    } as never)
    expect(updated.data).toMatchObject({
      amount_display: data.amount_display,
      payment_notes: data.payment_notes,
      reference: null,
      verification: data.verification,
    })
    const authorized = await provider.authorizePayment({
      data: stale,
      context: { idempotency_key: "payses_1" },
    } as never)
    expect(authorized.status).toBe(PaymentSessionStatus.AUTHORIZED)
    expect(authorized.data).toMatchObject({
      amount_display: data.amount_display,
      payment_notes: data.payment_notes,
      reference: null,
    })
  })
})

describe("admin views", () => {
  const flaggedRow = {
    id: "css_1",
    payment_session_id: "ps_1",
    payment_collection_id: "pc_1",
    cart_id: "cart_1",
    chain: "polygon",
    tx_hash: HASH,
    amount: "25004217",
    status: "flagged",
    last_error: `${CANCELED_PAYMENT_ORDER_CODE}: order order_1 was placed with crypto payment pay_1, ...`,
    flagged_at: new Date(NOW),
  } as unknown as SessionStateRow

  it("lists a flagged canceled-payment order with its kind and order id", () => {
    expect(toStaffActionView(flaggedRow)).toMatchObject({
      kind: "paid_order_canceled_payment",
      order_id: "order_1",
      tx_hash: HASH,
      flagged_at: new Date(NOW).toISOString(),
    })
    expect(toStaffActionView({ ...flaggedRow, status: "completed" } as SessionStateRow)).toBeNull()
  })

  it("an open order with a canceled crypto payment needs staff even before the job flagged it", () => {
    const canceled = { id: "pay_1", canceled_at: new Date(NOW), payment_session_id: "ps_1" }
    const view = toOrderCryptoView({ status: "pending" }, canceled, null)
    expect(view).toMatchObject({ payment_status: "canceled", needs_staff_action: true })
    expect(view.message).toMatch(/^PAID CRYPTO ORDER NEEDS STAFF ACTION/)
    expect(toOrderCryptoView({ status: "canceled" }, canceled, null).needs_staff_action).toBe(false)
    expect(toOrderCryptoView({ status: "pending" }, { id: "pay_2" }, null)).toMatchObject({
      payment_status: "authorized",
      needs_staff_action: false,
      message: null,
    })
  })
})
