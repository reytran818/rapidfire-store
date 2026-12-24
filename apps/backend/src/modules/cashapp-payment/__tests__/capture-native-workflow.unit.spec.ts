// Use the installed capture workflow, grouped event bus and email subscriber. Only persistence and email transport are fixtures.
jest.mock("@medusajs/medusa/core-flows", () => {
  const core = require("node:path").dirname(require.resolve("@medusajs/core-flows"))
  return {
    ...jest.requireActual(`${core}/payment/workflows/capture-payment.js`),
    ...jest.requireActual(`${core}/payment/steps/capture-payment.js`),
    ...jest.requireActual(`${core}/order/steps/add-order-transaction.js`),
    ...jest.requireActual(`${core}/common/steps/use-query-graph.js`),
  }
})

import { ContainerRegistrationKeys, createMedusaContainer, MedusaError, Modules } from "@medusajs/framework/utils"
jest.mock("../../../lib/email/send", () => ({
  ...jest.requireActual("../../../lib/email/send"),
  sendEmail: async (container: any, input: unknown) => {
    container.resolve("testOutbox").push(input)
    return { status: "sent" }
  },
}))

jest.mock("bullmq", () => ({
  Queue: class {
    constructor(_name: string, private options: any) {}
    async addBulk(events: unknown[]) { return this.options.connection.enqueue(events) }
  },
}))

import { groupedEventBus } from "./grouped-event-bus"
import paymentCapturedEmail from "../../../subscribers/payment-captured-email"
import { captureCashAppPaymentWorkflow } from "../workflows/capture-cashapp-payment"
import { memoryCashAppLedger } from "./fake-ledger"
import PaymentModule from "@medusajs/payment"

const PaymentModuleService = PaymentModule.service!

// These regressions run installed nested workflows under the shared build-lane load.
jest.setTimeout(30_000)

type Capture = { id: string; amount: number; raw_amount: { value: string; precision: number }; created_by: string }
type Transaction = {
  id: string
  order_id: string
  reference: string
  reference_id: string
  amount: unknown
  currency_code: string
}

function world() {
  const { ledger, rows, events } = memoryCashAppLedger()
  const payments = new Map(["pay_a", "pay_b"].map((id) => [id, {
    id, provider_id: "pp_cashapp_default", amount: 56.99, currency_code: "usd",
    payment_session_id: `ps_${id}`, payment_collection_id: `pc_${id}`,
    payment_collection: { order: { id: `order_${id}` } },
    data: { reference: id === "pay_a" ? "RF-7K2Q" : "RF-8K2Q" },
    captured_at: null as string | null, captures: [] as Capture[],
  }]))
  const transactions: Transaction[] = []
  let transactionSeq = 0
  let missingCaptureQuery = false
  const capturePayment = jest.fn(async (input: { payment_id: string; captured_by: string }) => {
    const payment = payments.get(input.payment_id)!
    payment.captured_at = "2026-10-10T12:00:00Z"
    payment.captures.push({
      id: `capt_${payment.id}`, amount: 56.99,
      raw_amount: { value: "56.99", precision: 20 }, created_by: input.captured_by,
    })
    return payment
  })
  const logger = { info: () => undefined, warn: () => undefined, error: () => undefined }
  const transport = groupedEventBus(logger)
  const eventBus = transport.bus
  const delivered: Array<{ template: string; rendered: { text: string } }> = []
  const received: unknown[] = []
  const pending: Promise<unknown>[] = []
  const scope = createMedusaContainer()
  scope.register("testOutbox", { resolve: () => delivered } as never)
  scope.register(ContainerRegistrationKeys.LOGGER, { resolve: () => logger } as never)
  scope.register("delivery", { resolve: () => ({ listDeliveryHolds: async () => [] }) } as never)
  scope.register("cashAppLedger", { resolve: () => ledger } as never)
  scope.register(Modules.PAYMENT, { resolve: () => ({
    capturePayment: async (input: { payment_id: string; captured_by: string }) =>
      payments.get(input.payment_id)!.captured_at ? payments.get(input.payment_id) : capturePayment(input),
    retrievePayment: async (id: string) => payments.get(id),
  }) } as never)
  scope.register(Modules.EVENT_BUS, { resolve: () => eventBus } as never)
  scope.register(ContainerRegistrationKeys.QUERY, { resolve: () => ({
    graph: async ({ entity, filters, fields }: { entity: string; filters: { id: string }; fields: string[] }, options?: { throwIfKeyNotFound?: boolean }) => {
      if (entity === "order_cart") return { data: [] }
      // The record disappears between the initial load and the capture repair query.
      if (missingCaptureQuery && entity === "payment" && fields.includes("captures.raw_amount")) {
        if (options?.throwIfKeyNotFound) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Captured Cash App payment is missing")
        return { data: [] }
      }
      return { data: entity === "payment" ? [payments.get(filters.id)] : [{
        id: filters.id, status: "pending", created_at: "2026-10-10T11:00:00Z", fulfillments: [],
        display_id: 1042, email: "buyer@example.com", currency_code: "usd", total: 56.99, items: [],
        payment_collections: [{ status: "completed", payments: [payments.get("pay_a")], payment_sessions: [] }],
      }] }
    },
  }) } as never)
  scope.register(ContainerRegistrationKeys.REMOTE_QUERY, { resolve: () => async (
    { variables }: { variables: { payment_collection_id: string } }
  ) => [{ order: { id: [...payments.values()].find((p) => p.payment_collection_id === variables.payment_collection_id)!.payment_collection.order.id } }] } as never)
  scope.register(Modules.ORDER, { resolve: () => ({
    listOrderTransactions: async ({ $or }: { $or: Array<Record<string, unknown>> }) =>
      transactions.filter((row) => $or.some((match) => Object.entries(match).every(([key, value]) => row[key as keyof Transaction] === value))),
    addOrderTransactions: async (data: Omit<Transaction, "id">[]) => {
      const added = data.map((row) => ({ ...row, id: `otrx_${++transactionSeq}` }))
      transactions.push(...added)
      return added
    },
    deleteOrderTransactions: async (ids: string[]) => {
      for (let i = transactions.length - 1; i >= 0; i--) {
        if (ids.includes(transactions[i].id)) transactions.splice(i, 1)
      }
    },
  }) } as never)
  const subscriber = async (event: any) => {
    received.push(event.data)
    const delivery = paymentCapturedEmail({ event, container: scope } as never)
    pending.push(delivery)
    await delivery
  }
  eventBus.subscribe("payment.captured", subscriber, { subscriberId: "test-capture-email" })
  const flush = async () => {
    await new Promise((resolve) => setImmediate(resolve))
    await Promise.all(pending)
  }
  const close = () => eventBus.unsubscribe("payment.captured", subscriber, { subscriberId: "test-capture-email" })
  return { scope, ledger, rows, events, payments, transactions, capturePayment, eventBus, delivered, received, flush, close, transport,
    hideCaptureQuery: () => { missingCaptureQuery = true },
  }
}

// Keep the installed module's capture, provider-dispatch and collection-recalculation paths real.
// Persistence alone is synthetic, with a collection write failure after the capture has committed.
function nativeCollectionWorld() {
  const w = world()
  const payment = Object.assign(w.payments.get("pay_a")!, {
    raw_amount: { value: "56.99", precision: 20 }, refunds: [],
  })
  const collection = {
    id: payment.payment_collection_id, amount: 56.99, currency_code: "usd",
    captured_amount: 0, status: "authorized", payments: [payment],
    payment_sessions: [{ status: "authorized", amount: 56.99 }],
  }
  const query = () => ({ where: () => ({ forUpdate: () => ({ select: async () => [] }) }) })
  query.raw = async () => []
  const manager = { getTransactionContext: () => query }
  const providerCapture = jest.fn(async () => ({ data: payment.data }))
  const collectionWrite = jest.fn(async (input) => {
    collection.captured_amount = Number(input.captured_amount)
    collection.status = input.status
    return collection
  })
  const service = new (PaymentModuleService as unknown as new (container: object, options: object) => InstanceType<typeof PaymentModuleService>)({
    baseRepository: { getFreshManager: () => manager, transaction: async (job: (em: unknown) => Promise<unknown>) => job(manager), serialize: async (value: unknown) => value },
    paymentService: { retrieve: async () => payment, update: async (input: object) => Object.assign(payment, input) },
    captureService: { create: async (input: any) => {
      const capture = { id: "capt_pay_a", amount: Number(input.amount), raw_amount: { value: String(input.amount), precision: 20 }, created_by: input.created_by }
      payment.captures.push(capture)
      return capture
    } },
    paymentProviderService: { capturePayment: providerCapture },
    paymentCollectionService: { retrieve: async () => collection, update: collectionWrite },
  }, {})
  Object.assign(service, { retrievePayment: async () => payment })
  w.scope.register(Modules.PAYMENT, { resolve: () => service } as never)
  return { ...w, collection, collectionWrite, providerCapture }
}

it("repairs collection totals before publishing a captured Mark paid retry without another provider capture", async () => {
  const w = nativeCollectionWorld()
  w.collectionWrite.mockRejectedValueOnce(new Error("collection unavailable"))
  const input = { payment_id: "pay_a", amount_received: "56.99", cashapp_txn_id: "D1", actor_id: "staff_original" }
  const failed = await captureCashAppPaymentWorkflow(w.scope).run({ input, throwOnError: false })
  expect(failed.errors[0]?.error.message).toBe("collection unavailable")
  expect(w.payments.get("pay_a")?.captures).toHaveLength(1)
  expect(w.collection).toMatchObject({ captured_amount: 0, status: "authorized" })
  await w.flush()
  expect(w.received).toEqual([])
  await captureCashAppPaymentWorkflow(w.scope).run({ input })
  await w.flush()
  expect(w.collection).toMatchObject({ captured_amount: 56.99, status: "completed" })
  expect(w.providerCapture).toHaveBeenCalledTimes(1)
  expect(w.payments.get("pay_a")?.captures).toHaveLength(1)
  expect(w.transactions).toHaveLength(1)
  expect(w.received).toEqual([{ id: "pay_a" }])
  expect(w.delivered).toHaveLength(1)
  w.close()
})

it("refuses captured retry success and publication until the native collection repair succeeds", async () => {
  const w = nativeCollectionWorld()
  w.collectionWrite.mockRejectedValue(new Error("collection unavailable"))
  const input = { payment_id: "pay_a", amount_received: "56.99", cashapp_txn_id: "D1", actor_id: "staff_original" }
  await captureCashAppPaymentWorkflow(w.scope).run({ input, throwOnError: false })
  const retry = await captureCashAppPaymentWorkflow(w.scope).run({ input, throwOnError: false })
  expect(retry.errors[0]?.error.message).toBe("collection unavailable")
  await w.flush()
  expect(w.received).toEqual([])
  expect(w.events.filter((event) => event.action === "marked_paid")).toHaveLength(0)
  expect(w.providerCapture).toHaveBeenCalledTimes(1)
  w.close()
})

it.each(["fields", "event"] as const)("retains an irreversible native capture after the audit %s write fails and repairs it once", async (failure) => {
  const w = world()
  if (failure === "fields") {
    const update = w.ledger.updateCashAppPayments
    let unavailable = true
    w.ledger.updateCashAppPayments = jest.fn(async (input) => {
      if (input.status === "captured" && unavailable) {
        unavailable = false
        throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "audit unavailable")
      }
      return update(input)
    })
  } else {
    w.ledger.createCashAppPaymentEvents = jest.fn().mockRejectedValueOnce(new Error("audit unavailable"))
      .mockImplementation(w.ledger.createCashAppPaymentEvents)
  }
  const input = { payment_id: "pay_a", amount_received: "56.99", cashapp_txn_id: "#d1", actor_id: "staff_original", note: "Verified transfer" }
  const failed = await captureCashAppPaymentWorkflow(w.scope).run({ input, throwOnError: false })
  expect(failed.errors).toEqual([expect.objectContaining({ error: expect.objectContaining({ message: "audit unavailable" }) })])
  expect(w.payments.get("pay_a")?.captures).toHaveLength(1)
  expect(w.rows.find((r) => r.payment_id === "pay_a")?.cashapp_txn_id).toBe("D1")
  expect(w.transactions).toHaveLength(0)

  const reused = await captureCashAppPaymentWorkflow(w.scope).run({ input: { ...input, payment_id: "pay_b" }, throwOnError: false })
  expect(reused.errors[0]).toMatchObject({ error: { message: expect.stringContaining("already used") } })
  await w.flush()
  expect(w.received).toEqual([])
  expect(w.delivered).toEqual([])
  for (let i = 0; i < 2; i++) {
    const retry = await captureCashAppPaymentWorkflow(w.scope).run({ input: { ...input, cashapp_txn_id: null, actor_id: "staff_retry" } })
    expect(retry.result.already_captured).toBe(true)
  }
  expect(w.capturePayment).toHaveBeenCalledTimes(1)
  await w.flush()
  expect(w.received).toEqual([{ id: "pay_a" }])
  expect(w.delivered).toEqual([expect.objectContaining({
    template: "payment-received", rendered: expect.objectContaining({ text: expect.stringContaining("$56.99") }),
  })])
  w.close()
  expect(w.rows.find((r) => r.payment_id === "pay_a")).toMatchObject({ cashapp_txn_id: "D1", captured_by: "staff_original", staff_note: "Verified transfer" })
  expect(w.events.filter((e) => e.action === "marked_paid")).toEqual([
    expect.objectContaining({ actor_id: "staff_original", details: expect.objectContaining({ cashapp_txn_id: "D1" }) }),
  ])
  expect(w.transactions).toEqual([expect.objectContaining({
    order_id: "order_pay_a", amount: { value: "56.99", precision: 20 }, currency_code: "usd",
    reference: "capture", reference_id: "capt_pay_a",
  })])
})

it("fails the captured retry in the query step when native payment data is missing, retaining its transfer", async () => {
  const w = world()
  await w.capturePayment({ payment_id: "pay_a", captured_by: "staff_original" })
  w.hideCaptureQuery()
  const retry = await captureCashAppPaymentWorkflow(w.scope).run({
    input: { payment_id: "pay_a", amount_received: "56.99", cashapp_txn_id: "D1", actor_id: "staff_retry" },
    throwOnError: false,
  })
  expect(retry.errors).toEqual([expect.objectContaining({ error: expect.objectContaining({ type: MedusaError.Types.NOT_FOUND }) })])
  expect(w.rows.find((r) => r.payment_id === "pay_a")?.cashapp_txn_id).toBe("D1")
  expect(w.capturePayment).toHaveBeenCalledTimes(1)
  expect(w.events).toHaveLength(0)
  expect(w.transactions).toHaveLength(0)
  w.close()
})

it("publishes each native capture once across successful workflow retries", async () => {
  const w = world()
  const input = { payment_id: "pay_a", amount_received: "56.99", cashapp_txn_id: "#d9", actor_id: "staff_original" }
  for (let i = 0; i < 3; i++) await captureCashAppPaymentWorkflow(w.scope).run({ input })
  await w.flush()
  expect(w.received).toEqual([{ id: "pay_a" }])
  expect(w.delivered).toHaveLength(1)
  w.close()
})

it("does not redeliver after queue publication succeeds but the durable publication record fails", async () => {
  const w = world()
  const create = w.ledger.createCashAppPaymentEvents
  let fail = true
  w.ledger.createCashAppPaymentEvents = async (input) => {
    if (!Array.isArray(input) && input.action === "capture_published" && fail) {
      fail = false
      throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "publication record unavailable")
    }
    return create(input)
  }
  const input = { payment_id: "pay_a", amount_received: "56.99", cashapp_txn_id: "#d9", actor_id: "staff_original" }
  const failed = await captureCashAppPaymentWorkflow(w.scope).run({ input, throwOnError: false })
  expect(failed.errors).toEqual([expect.objectContaining({ error: expect.objectContaining({ message: "publication record unavailable" }) })])
  await w.flush()
  expect(w.received).toEqual([{ id: "pay_a" }])
  for (let i = 0; i < 2; i++) await captureCashAppPaymentWorkflow(w.scope).run({ input })
  await w.flush()
  expect(w.received).toEqual([{ id: "pay_a" }])
  expect(w.delivered).toHaveLength(1)
  expect(w.events.filter((event) => event.action === "capture_published")).toHaveLength(1)
  w.close()
})

it("retries failed group release before marking a capture published", async () => {
  const w = world()
  w.transport.failNextRelease()
  const input = { payment_id: "pay_a", amount_received: "56.99", cashapp_txn_id: "#d9", actor_id: "staff_original" }
  const failed = await captureCashAppPaymentWorkflow(w.scope).run({ input, throwOnError: false })
  expect(failed.errors).toEqual([expect.objectContaining({ error: expect.objectContaining({ message: "queue unavailable" }) })])
  expect(w.received).toEqual([])
  expect(w.events.filter((event) => event.action === "capture_published")).toHaveLength(0)
  await captureCashAppPaymentWorkflow(w.scope).run({ input })
  await w.flush()
  expect(w.received).toEqual([{ id: "pay_a" }])
  expect(w.delivered).toHaveLength(1)
  w.close()
})

it("deduplicates by capture id while still publishing a distinct native capture", async () => {
  const w = world()
  const input = { payment_id: "pay_a", amount_received: "56.99", cashapp_txn_id: "#d9", actor_id: "staff_original" }
  const payment = w.payments.get("pay_a")!
  payment.captured_at = "2026-10-10T12:00:00Z"
  payment.captures.push({
    id: "capt_first", amount: 28.49, raw_amount: { value: "28.49", precision: 20 }, created_by: "staff_original",
  })
  payment.captures.push({
    id: "capt_second", amount: 28.50, raw_amount: { value: "28.50", precision: 20 }, created_by: "staff_original",
  })
  await captureCashAppPaymentWorkflow(w.scope).run({ input })
  await captureCashAppPaymentWorkflow(w.scope).run({ input })
  await w.flush()
  expect(w.received).toEqual([{ id: "pay_a" }, { id: "pay_a" }])
  expect(w.events.filter((event) => event.action === "capture_published").map((event) => event.details?.capture_id))
    .toEqual(["capt_first", "capt_second"])
  w.close()
})

it("requires a Cash App transaction id: nothing is captured without one", async () => {
  const w = world()
  const base = { payment_id: "pay_a", amount_received: "56.99", actor_id: "staff_original" }
  for (const missing of [undefined, null, "", "  ", "#"]) {
    const run = await captureCashAppPaymentWorkflow(w.scope).run({ input: { ...base, cashapp_txn_id: missing as never }, throwOnError: false })
    expect(run.errors[0]).toMatchObject({ error: { message: expect.stringContaining("transaction ID") } })
  }
  expect(w.payments.get("pay_a")?.captures ?? []).toHaveLength(0)
  const ok = await captureCashAppPaymentWorkflow(w.scope).run({ input: { ...base, cashapp_txn_id: "#d1" } })
  expect(ok.result.already_captured).toBe(false)
  expect(w.payments.get("pay_a")?.captures).toHaveLength(1)
  // The captured retry keeps working without re-entering it: the ledger row holds D1.
  const retry = await captureCashAppPaymentWorkflow(w.scope).run({ input: { ...base, cashapp_txn_id: null } })
  expect(retry.result.already_captured).toBe(true)
})

it("a captured payment whose ledger row has no transaction id (captured before the id was required) is repaired only when staff supply the id", async () => {
  const w = world()
  const base = { payment_id: "pay_a", amount_received: "56.99", actor_id: "staff_original" }
  await captureCashAppPaymentWorkflow(w.scope).run({ input: { ...base, cashapp_txn_id: "#d1" } })
  const row = w.rows.find((r) => r.payment_id === "pay_a")!
  row.cashapp_txn_id = null
  const blank = await captureCashAppPaymentWorkflow(w.scope).run({ input: { ...base, cashapp_txn_id: null }, throwOnError: false })
  expect(blank.errors[0]).toMatchObject({ error: { message: expect.stringContaining("transaction ID") } })
  expect(row.cashapp_txn_id ?? null).toBeNull()
  const fixed = await captureCashAppPaymentWorkflow(w.scope).run({ input: { ...base, cashapp_txn_id: "#d1", actor_id: "staff_retry" } })
  expect(fixed.result.already_captured).toBe(true)
  expect(w.rows.find((r) => r.payment_id === "pay_a")?.cashapp_txn_id).toBe("D1")
  expect(w.payments.get("pay_a")?.captures).toHaveLength(1)
  w.close()
})
