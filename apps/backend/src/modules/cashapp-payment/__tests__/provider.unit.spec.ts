import { MedusaError, PaymentSessionStatus } from "@medusajs/framework/utils"
import type { CashAppLedger, CashAppPaymentEventRecord, CashAppPaymentRecord } from "../lib/ledger-types"
import CashAppPaymentProviderService from "../service"

// In-memory stand-in for the cashAppLedger module service.
function fakeLedger() {
  const rows: CashAppPaymentRecord[] = []
  const events: Partial<CashAppPaymentEventRecord>[] = []
  let seq = 0
  const matches = (row: CashAppPaymentRecord, filters: Record<string, unknown> = {}) =>
    Object.entries(filters).every(([key, value]) =>
      Array.isArray(value)
        ? value.includes((row as Record<string, unknown>)[key])
        : (row as Record<string, unknown>)[key] === value
    )
  const ledger: CashAppLedger = {
    async listCashAppPayments(filters, config) {
      const found = rows.filter((r) => matches(r, filters)).reverse()
      return found.slice(0, config?.take ?? found.length)
    },
    async createCashAppPayments(data) {
      if (rows.some((r) => r.reference === data.reference)) {
        throw new Error("duplicate reference")
      }
      const row = {
        id: `capay_${++seq}`,
        payment_session_id: null,
        payment_collection_id: null,
        payment_id: null,
        order_id: null,
        placed_at: null,
        customer_reported_name: null,
        customer_reported_at: null,
        customer_report_count: 0,
        captured_at: null,
        captured_by: null,
        capture_id: null,
        cashapp_txn_id: null,
        staff_note: null,
        canceled_at: null,
        canceled_by: null,
        cancel_reason: null,
        ...data,
      } as CashAppPaymentRecord
      rows.push(row)
      return row
    },
    async updateCashAppPayments(data) {
      const row = rows.find((r) => r.id === data.id)!
      Object.assign(row, data)
      return { ...row }
    },
    async listCashAppPaymentEvents() {
      return events as CashAppPaymentEventRecord[]
    },
    async createCashAppPaymentEvents(data) {
      events.push(...(Array.isArray(data) ? data : [data]))
      return [] as CashAppPaymentEventRecord[]
    },
  }
  return { ledger, rows, events }
}

const sessions: Record<string, { payment_collection_id: string; amount: number; currency_code: string }> = {}
const payment = {
  async retrievePaymentSession(id: string) {
    return sessions[id]
  },
}

const savedEnv: Record<string, string | undefined> = {}
const KEYS = ["CASHAPP_CASHTAG", "CASHAPP_AUTO_CANCEL_HOURS", "CASHAPP_PROCESSING_FEE_PERCENT"]

beforeEach(() => {
  for (const key of KEYS) {
    savedEnv[key] = process.env[key]
    delete process.env[key]
  }
})
afterEach(() => {
  for (const key of KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
})

function provider(env: Record<string, string> = { CASHAPP_CASHTAG: "$RapidFire" }) {
  Object.assign(process.env, env)
  const fake = fakeLedger()
  const service = new CashAppPaymentProviderService(
    { cashAppLedger: fake.ledger, payment } as never,
    {}
  )
  return { service, ...fake }
}

describe("Cash App provider", () => {
  it("refuses to start a payment when CASHAPP_CASHTAG is unset", async () => {
    const { service, rows } = provider({})
    await expect(
      service.initiatePayment({
        amount: 54.98,
        currency_code: "usd",
        data: { session_id: "payses_1" },
      } as never)
    ).rejects.toThrow(MedusaError)
    expect(rows).toHaveLength(0)
  })

  it("gives the session a reference, exact amount, link and expiry, ignoring client data", async () => {
    const { service, rows } = provider()
    sessions.payses_1 = { payment_collection_id: "pay_col_1", amount: 54.98, currency_code: "usd" }
    const result = await service.initiatePayment({
      amount: 54.98,
      currency_code: "usd",
      data: { session_id: "payses_1", reference: "RF-HACK", amount: "0.01", cashtag: "evil" },
    } as never)
    const data = result.data as Record<string, unknown>
    expect(result.status).toBe(PaymentSessionStatus.PENDING)
    expect(data.reference).toMatch(/^RF-[2-9A-Z]{4}$/)
    expect(data.reference).not.toBe("RF-HACK")
    expect(data).toMatchObject({
      cashtag: "RapidFire",
      amount: "54.98",
      amount_cents: 5498,
      pay_url: "https://cash.app/$RapidFire/54.98",
    })
    expect(Date.parse(data.expires_at as string)).toBeGreaterThan(Date.now() + 47 * 3_600_000)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ payment_collection_id: "pay_col_1", status: "pending" })
  })

  it("keeps the same reference when the customer re-selects Cash App on the same cart", async () => {
    const { service, rows } = provider()
    sessions.payses_a = { payment_collection_id: "pay_col_2", amount: 20, currency_code: "usd" }
    sessions.payses_b = { payment_collection_id: "pay_col_2", amount: 25, currency_code: "usd" }
    const first = await service.initiatePayment({ amount: 20, currency_code: "usd", data: { session_id: "payses_a" } } as never)
    const second = await service.initiatePayment({ amount: 25, currency_code: "usd", data: { session_id: "payses_b" } } as never)
    expect((second.data as Record<string, unknown>).reference).toBe((first.data as Record<string, unknown>).reference)
    expect((second.data as Record<string, unknown>).amount).toBe("25.00")
    expect(rows).toHaveLength(1)
  })

  it("rejects non-USD and zero totals", async () => {
    const { service } = provider()
    await expect(
      service.initiatePayment({ amount: 10, currency_code: "eur", data: { session_id: "x" } } as never)
    ).rejects.toThrow("USD")
    await expect(
      service.initiatePayment({ amount: 0, currency_code: "usd", data: { session_id: "x" } } as never)
    ).rejects.toThrow("above $0")
  })

  it("authorizes (order placed, NOT paid) from the ledger and the stored amount", async () => {
    const { service, rows, events } = provider()
    sessions.payses_3 = { payment_collection_id: "pay_col_3", amount: 54.98, currency_code: "usd" }
    const init = await service.initiatePayment({ amount: 54.98, currency_code: "usd", data: { session_id: "payses_3" } } as never)
    const tampered = { ...(init.data as object), amount: "0.01", captured: true, extra: "x" }
    const auth = await service.authorizePayment({ data: tampered, context: { idempotency_key: "payses_3" } } as never)
    expect(auth.status).toBe(PaymentSessionStatus.AUTHORIZED)
    const data = auth.data as Record<string, unknown>
    expect(data.amount).toBe("54.98")
    expect(data.captured).toBeUndefined()
    expect(data.extra).toBeUndefined()
    expect(data.placed_at).toBeDefined()
    expect(rows[0].status).toBe("placed")
    expect(rows[0].captured_at).toBeNull()
    expect(events.map((e) => e.action)).toEqual(["order_placed"])
  })

  it("refuses to place an order for an unknown session", async () => {
    const { service } = provider()
    const auth = await service.authorizePayment({ data: { reference: "RF-2222" }, context: { idempotency_key: "nope" } } as never)
    expect(auth.status).toBe(PaymentSessionStatus.ERROR)
  })

  it("records a capture once, and never twice", async () => {
    const { service, rows, events } = provider()
    sessions.payses_4 = { payment_collection_id: "pay_col_4", amount: 10, currency_code: "usd" }
    const init = await service.initiatePayment({ amount: 10, currency_code: "usd", data: { session_id: "payses_4" } } as never)
    const auth = await service.authorizePayment({ data: init.data, context: { idempotency_key: "payses_4" } } as never)
    await service.capturePayment({ data: auth.data, context: { idempotency_key: "capt_1" } } as never)
    const capturedAt = rows[0].captured_at
    await service.capturePayment({ data: auth.data, context: { idempotency_key: "capt_2" } } as never)
    expect(rows[0]).toMatchObject({ status: "captured", capture_id: "capt_1" })
    expect(rows[0].captured_at).toBe(capturedAt)
    expect(events.filter((e) => e.action === "payment_captured")).toHaveLength(1)
    // A canceled-after-capture call does not undo the capture.
    await service.cancelPayment({ data: auth.data } as never)
    expect(rows[0].status).toBe("captured")
  })
})
