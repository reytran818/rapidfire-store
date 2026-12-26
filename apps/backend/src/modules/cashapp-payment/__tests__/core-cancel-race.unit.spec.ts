// Keep native cancellation, refund selection and payment steps. Credit-line persistence is unrelated to the race.
jest.mock(require("node:path").join(require("node:path").dirname(require.resolve("@medusajs/core-flows")), "order/workflows/payments/create-order-refund-credit-lines.js"), () => {
  const { createWorkflow, WorkflowResponse } = require("@medusajs/framework/workflows-sdk")
  return { createOrderRefundCreditLinesWorkflow: createWorkflow("test-cancel-credit-lines", () => new WorkflowResponse(undefined)) }
})
jest.mock("@medusajs/core-flows", () => {
  const core = require("node:path").dirname(require.resolve("@medusajs/core-flows"))
  return jest.requireActual(`${core}/order/workflows/cancel-order.js`)
})
jest.mock("@medusajs/medusa/core-flows", () => {
  const core = require("node:path").dirname(require.resolve("@medusajs/core-flows"))
  return {
    ...jest.requireActual(`${core}/order/workflows/cancel-order.js`),
    ...jest.requireActual(`${core}/payment/workflows/capture-payment.js`),
    ...jest.requireActual(`${core}/payment/steps/capture-payment.js`),
    ...jest.requireActual(`${core}/order/steps/add-order-transaction.js`),
    ...jest.requireActual(`${core}/common/steps/use-query-graph.js`),
    ...jest.requireActual(`${core}/common/steps/emit-event.js`),
    ...jest.requireActual(`${core}/locking/steps/acquire-lock.js`),
    ...jest.requireActual(`${core}/locking/steps/release-lock.js`),
  }
})

jest.mock("../../crypto-payment/lib/config", () => ({ loadCryptoConfig: () => ({ signingSecret: "capture-test-secret" }) }))

import { ContainerRegistrationKeys, createMedusaContainer, MedusaError, Modules } from "@medusajs/framework/utils"
import { POST as cancelOrder } from "../../../api/admin/orders/[id]/cancel/route"
import { POST as markPaid } from "../../../api/admin/cashapp/payments/[id]/capture/route"
import { memoryCashAppLedger } from "./fake-ledger"
import { allocatedRefundPaymentWorkflow, clearUnconfirmedRefundWorkflow } from "../../../workflows/loyalty/refund-payment"
import { FakeLoyaltyService } from "../../../lib/loyalty/__tests__/fakes"
import { EventEmitter } from "node:events"
import { capturePaymentWorkflow } from "@medusajs/medusa/core-flows"
import { lockOrderForCapture, lockOrderForCollectionCapture } from "../../../api/admin/payments/capture-lock"
import { captureOneCryptoPayment } from "../../crypto-payment/lib/capture-container"
import { signVerification } from "../../crypto-payment/lib/signature"
import PaymentModule from "@medusajs/payment"

const PaymentModuleService = PaymentModule.service!

// These regressions run installed nested workflows under the shared build-lane load.
jest.setTimeout(30_000)

const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

function world(providerId = "pp_cashapp_default", amount = 56.99) {
  const { ledger, events } = memoryCashAppLedger()
  const scope = createMedusaContainer()
  const payment = {
    id: "pay_a", provider_id: providerId, amount, currency_code: "usd", metadata: {} as Record<string, any>,
    payment_collection_id: "pc_a", payment_session_id: "ps_a", data: { reference: "RF-7K2Q" },
    captured_at: null as string | null, canceled_at: null as string | null,
    raw_amount: { value: String(amount), precision: 20 },
    captures: [] as any[], refunds: [] as any[], payment_collection: { status: "authorized", order: { id: "order_a" } },
  }
  const collection = { id: "pc_a", amount, currency_code: "usd", status: "authorized", payments: [payment],
    payment_sessions: [{ status: "authorized", amount }] }
  const creditLines: any[] = []
  const changes: any[] = []
  const actions: any[] = []
  const order = { credit_lines: creditLines, id: "order_a", status: "pending", total: amount, item_subtotal: amount, currency_code: "usd",
    summary: { pending_difference: -amount }, created_at: "2026-10-10T11:00:00Z", items: [], fulfillments: [], payment_collections: [collection] }
  const firstRead = deferred()
  const resumeRead = deferred()
  const captureStarted = deferred()
  const resumeCapture = deferred()
  const lockBlocked = deferred()
  const refundCommitted = deferred()
  const resumeRefund = deferred()
  let failRefund = false
  let failCredit = false
  let holdRefund = false
  let pauseCancelRead = false
  let paused = false
  let holdCapture = false
  const tails = new Map<string, Promise<void>>()
  const held = new Set<string>()
  const lockAttempts: string[][] = []
  const transactions: any[] = []
  const logger = { error: () => undefined, warn: () => undefined, info: () => undefined }
  const locking = { execute: async (keys: string | string[], work: () => Promise<unknown>) => {
    const identities = [keys].flat()
    lockAttempts.push(identities)
    if (identities.some((key) => held.has(key))) lockBlocked.resolve()
    const previous = Promise.all(identities.map((key) => tails.get(key)))
    const release = deferred()
    for (const key of identities) tails.set(key, release.promise)
    await previous
    for (const key of identities) held.add(key)
    try {
      return await work()
    } finally {
      for (const key of identities) held.delete(key)
      release.resolve()
    }
  } }
  scope.register(Modules.LOCKING, { resolve: () => locking } as never)
  scope.register("cashAppLedger", { resolve: () => ledger } as never)
  const loyalty = new FakeLoyaltyService()
  loyalty.settings.program_enabled = false
  scope.register("loyalty", { resolve: () => loyalty } as never)
  scope.register(ContainerRegistrationKeys.LOGGER, { resolve: () => logger } as never)
  scope.register(ContainerRegistrationKeys.QUERY, { resolve: () => ({ graph: async ({ entity, fields }: any) => {
    if (entity === "payment_collection") return { data: [{ id: "pc_a", order: { id: "order_a" } }] }
    if (entity === "payment" || entity === "payments") return { data: [structuredClone(payment)] }
    if (entity === "refunds") return { data: structuredClone(payment.refunds) }
    const snapshot = structuredClone(order)
    // Pause the native cancellation's first payment-state snapshot, after its read and before selection.
    if (pauseCancelRead && !paused && fields.includes("payment_collections.payments.captures.id")) {
      paused = true
      firstRead.resolve()
      await resumeRead.promise
    }
    return { data: [snapshot] }
  } }) } as never)
  scope.register(ContainerRegistrationKeys.REMOTE_QUERY, { resolve: () => async ({ entryPoint }: any) => entryPoint === "order_payment_collection" ? [{ order: { id: "order_a" } }] : [structuredClone(order)] } as never)
  const publication = jest.fn(async () => undefined)
  scope.register(Modules.EVENT_BUS, { resolve: () => ({ emit: publication, clearGroupedEvents: async () => undefined, releaseGroupedEvents: async () => undefined }) } as never)
  const query = () => ({ where: () => ({ forUpdate: () => ({ select: async () => [] }) }) })
  query.raw = async () => []
  const manager = { getTransactionContext: () => query }
  const providerRefund = jest.fn(async () => {
    const row = payment.refunds[payment.refunds.length - 1]
    if (row.metadata?.staff_refund_operation && holdRefund) {
      refundCommitted.resolve()
      await resumeRefund.promise
      if (failRefund) throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "refund dispatch refused")
    }
    return { data: payment.data }
  })
  const providerCapture = jest.fn(async () => {
    captureStarted.resolve()
    if (holdCapture) await resumeCapture.promise
    return { data: payment.data }
  })
  const collectionWrite = jest.fn(async (input: any) => {
    collection.status = input.status
    payment.payment_collection.status = input.status
    return collection
  })
  // Keep the installed capture and collection recalculation real, including its captured-retry path.
  const nativePayment = new (PaymentModuleService as unknown as new (container: object, options: object) => InstanceType<typeof PaymentModuleService>)({
    baseRepository: { getFreshManager: () => manager, transaction: async (job: (em: unknown) => Promise<unknown>) => job(manager), serialize: async (value: unknown) => value },
    paymentService: { retrieve: async () => payment, update: async (input: object) => Object.assign(payment, input) },
    captureService: { create: async (input: any) => {
      const capture = { id: "capt_a", amount: Number(input.amount), raw_amount: { value: String(input.amount), precision: 20 }, created_by: input.created_by }
      payment.captures.push(capture)
      return capture
    } },
    refundService: { create: async (input: any) => {
      const row = { id: `ref_${payment.refunds.length + 1}`, amount: Number(input.amount), raw_amount: { value: String(input.amount), precision: 20 }, metadata: input.metadata }
      payment.refunds.push(row)
      return row
    }, delete: async ({ id }: { id: string }) => {
      payment.refunds.splice(payment.refunds.findIndex((row) => row.id === id), 1)
      return []
    } },
    paymentProviderService: { capturePayment: providerCapture, refundPayment: providerRefund },
    paymentCollectionService: { retrieve: async () => collection, update: collectionWrite },
  }, {})
  Object.assign(nativePayment, {
    retrievePayment: async () => structuredClone(payment),
  })
  const updatePayment = jest.fn(async (input: any) => {
    payment.metadata = { ...payment.metadata, ...input.metadata }
    return structuredClone(payment)
  })
  scope.register("staff", { resolve: () => ({ createStaffNotes: async () => ({}) }) } as never)
  scope.register(Modules.PAYMENT, { resolve: () => ({
    retrievePayment: async (id: string) => structuredClone(order.payment_collections.flatMap((collection) => collection.payments).find((row) => row.id === id)),
    updatePayment,
    capturePayment: nativePayment.capturePayment.bind(nativePayment),
    cancelPayment: async () => {
      payment.canceled_at = "2026-10-10T12:01:00Z"
      return structuredClone(payment)
    },
    refundPayment: nativePayment.refundPayment.bind(nativePayment),
    listPaymentCollections: async () => [structuredClone(collection)],
    updatePaymentCollections: async (_selector: unknown, input: any) => {
      collection.status = input.status
      payment.payment_collection.status = input.status
      return [structuredClone(collection)]
    },
  }) } as never)
  scope.register(Modules.ORDER, { resolve: () => ({
    retrieveOrder: async () => structuredClone(order),
    listOrderChanges: async () => changes.filter((row) => row.status === "pending").map((row) => ({
      ...row, actions: actions.filter((action) => action.order_change_id === row.id),
    })),
    createOrderChange: async (input: any) => {
      const row = { ...input, id: `change_${changes.length + 1}`, version: 1, status: "pending" }
      changes.push(row)
      return row
    },
    addOrderAction: async (input: any) => { actions.push(input); return input },
    confirmOrderChange: async (id: string) => {
      if (failCredit) {
        failCredit = false
        throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "credit line write failed")
      }
      const change = changes.find((row) => row.id === id)
      for (const action of actions.filter((row) => row.order_change_id === id)) {
        creditLines.push({ amount: action.amount, reference: action.reference, reference_id: action.reference_id })
      }
      change.status = "confirmed"
      return change
    },
    listOrderTransactions: async ({ $or }: any) => transactions.filter((row) => $or.some((match: any) => Object.entries(match).every(([key, value]) => row[key] === value))),
    addOrderTransactions: async (rows: any[]) => {
      const added = rows.map((row) => ({ ...row, id: `otrx_${transactions.length + 1}` }))
      transactions.push(...added)
      return added
    },
    deleteOrderTransactions: async (ids: string[]) => {
      for (let i = transactions.length - 1; i >= 0; i--) {
        if (ids.includes(transactions[i].id)) transactions.splice(i, 1)
      }
    },
    listOrders: async () => [structuredClone(order)],
    listReturns: async () => [],
    cancel: async () => {
      order.status = "canceled"
      return [structuredClone(order)]
    },
  }) } as never)
  scope.register(ContainerRegistrationKeys.PG_CONNECTION, { resolve: () => ({ raw: async () => ({ rows: [{
    ...structuredClone(payment), order_id: order.id, order_status: order.status,
  }] }) }) } as never)
  const reservations: { id: string; line_item_id: string }[] = []
  scope.register(Modules.INVENTORY, { resolve: () => ({
    listReservationItems: async (filters: any) => reservations.filter((row) => !filters?.line_item_id || [filters.line_item_id].flat().includes(row.line_item_id)),
    deleteReservationItemsByLineItem: async (ids: string | string[]) => {
      for (let i = reservations.length - 1; i >= 0; i--) if ([ids].flat().includes(reservations[i].line_item_id)) reservations.splice(i, 1)
    },
  }) } as never)
  const response = () => ({ status: () => ({ json: (body: any) => body }), json: (body: any) => body })
  const request = (id: string) => ({ scope, params: { id }, auth_context: { actor_id: "staff_test", actor_type: "user" }, body: { amount_received: String(amount), cashapp_txn_id: "#race1" }, queryConfig: { fields: ["id", "status"] } })
  return { reservations, ledger, events, transactions, creditLines, publication, payment, order, collection, collectionWrite, providerCapture, providerRefund, updatePayment, firstRead, resumeRead, captureStarted, resumeCapture, lockBlocked, lockAttempts, refundCommitted, resumeRefund,
    failRefund: () => { failRefund = true },
    failCredit: () => { failCredit = true },
    clearRefund: () => clearUnconfirmedRefundWorkflow(scope).run({ input: { order_id: "order_a", payment_id: "pay_a", cleared_by: "staff_test", note: "Gateway checked" } }),
    refund: async (refundAmount = 10, pause = true, operationKey = "refund_operation_1") => {
      holdRefund = pause
      return allocatedRefundPaymentWorkflow(scope).run({ input: { order_id: "order_a", payment_id: "pay_a", amount: refundAmount, operation_key: operationKey } })
    },
    pauseCancel: () => { pauseCancelRead = true }, holdCapture: () => { holdCapture = true },
    capture: () => markPaid(request("pay_a") as never, response() as never),
    cryptoCapture: async () => {
      const claim = { session_id: "ps_a", chain: "ethereum", token: "USDC", address: "0xwallet", amount: "100000000", tx_hash: "0xhash" }
      Object.assign(payment.data, { ...claim, tx: { hash: "0xhash", status: "confirmed" },
        verification: { signature: signVerification("capture-test-secret", claim), verified_at: "2026-10-10T12:00:00Z" } })
      return captureOneCryptoPayment(scope, "pay_a")
    },
    coreCapture: async (collectionCapture = false) => {
      const res = new EventEmitter()
      return new Promise<void>((resolve, reject) => {
        const middleware = collectionCapture ? lockOrderForCollectionCapture : lockOrderForCapture
        middleware(request("pay_a") as never, res as never, ((error?: unknown) => {
          if (error) return reject(error)
          capturePaymentWorkflow(scope).run({ input: { payment_id: "pay_a", captured_by: "staff_test" } }).then(() => {
            res.emit("finish")
            resolve()
          }, (failure) => { res.emit("finish"); reject(failure) })
        }) as never).catch(reject)
      })
    },
    cancel: () => cancelOrder(request("order_a") as never, response() as never),
  }
}

it("repairs Mark paid after capture and native cancellation without reviving the collection", async () => {
  const w = world("pp_cashapp_default", 100)
  await w.capture()
  expect(w.collection.status).toBe("completed")
  await w.refund(100, false)
  await w.cancel()
  expect(w.order.status).toBe("canceled")
  expect(w.collection.status).toBe("canceled")
  expect(w.payment.refunds).toEqual([expect.objectContaining({ amount: 100 })])
  expect(w.payment.captures).toHaveLength(1)
  const collectionWrites = w.collectionWrite.mock.calls.length

  await w.capture()

  expect(w.order.status).toBe("canceled")
  expect(w.collection.status).toBe("canceled")
  expect(w.collectionWrite).toHaveBeenCalledTimes(collectionWrites)
  expect(w.providerCapture).toHaveBeenCalledTimes(1)
  expect(w.payment.captures).toHaveLength(1)
  expect(w.payment.refunds).toEqual([expect.objectContaining({ amount: 100 })])
})

it("repairs a captured Mark paid retry when only its collection is canceled", async () => {
  const w = world("pp_cashapp_default", 100)
  await w.capture()
  w.collection.status = "canceled"
  w.payment.payment_collection.status = "canceled"
  const collectionWrites = w.collectionWrite.mock.calls.length

  await w.capture()

  expect(w.order.status).toBe("pending")
  expect(w.collection.status).toBe("canceled")
  expect(w.collectionWrite).toHaveBeenCalledTimes(collectionWrites)
  expect(w.providerCapture).toHaveBeenCalledTimes(1)
  expect(w.payment.captures).toHaveLength(1)
  expect(w.payment.refunds).toEqual([])
})

it.each(["fields", "event"] as const)("repairs capture bookkeeping after audit %s failure, cancellation and repeated Mark paid retries", async (failure) => {
  const w = world("pp_cashapp_default", 100)
  if (failure === "fields") {
    const update = w.ledger.updateCashAppPayments
    let fail = true
    w.ledger.updateCashAppPayments = async (input) => {
      if (input.status === "captured" && fail) {
        fail = false
        throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "audit unavailable")
      }
      return update(input)
    }
  } else {
    const create = w.ledger.createCashAppPaymentEvents
    w.ledger.createCashAppPaymentEvents = jest.fn().mockRejectedValueOnce(new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "audit unavailable")).mockImplementation(create)
  }
  await expect(w.capture()).rejects.toMatchObject({ message: "audit unavailable" })
  expect(w.transactions).toEqual([])
  expect(w.payment.captures).toHaveLength(1)
  expect(w.events.filter((event) => event.action === "marked_paid")).toHaveLength(0)
  await w.refund(100, false)
  await w.cancel()
  // A canceled native payment must remain canceled during bookkeeping repair too.
  w.payment.canceled_at = "2026-10-10T12:01:00Z"
  const paymentCanceledAt = w.payment.canceled_at
  const collectionWrites = w.collectionWrite.mock.calls.length
  w.publication.mockClear()

  for (let i = 0; i < 2; i++) await w.capture()

  expect(w.transactions.filter((row) => row.reference === "capture")).toEqual([
    expect.objectContaining({ order_id: "order_a", reference_id: "capt_a", amount: { value: "100", precision: 20 } }),
  ])
  expect(w.events.filter((event) => event.action === "marked_paid")).toHaveLength(1)
  expect(w.order.status).toBe("canceled")
  expect(w.collection.status).toBe("canceled")
  expect(w.payment.canceled_at).toBe(paymentCanceledAt)
  expect(w.collectionWrite).toHaveBeenCalledTimes(collectionWrites)
  expect(w.providerCapture).toHaveBeenCalledTimes(1)
  expect(w.payment.captures).toHaveLength(1)
  expect(w.payment.refunds).toEqual([expect.objectContaining({ amount: 100 })])
  expect(w.publication).not.toHaveBeenCalled()
  expect(w.events.filter((event) => event.action === "capture_published")).toHaveLength(0)
})

it("holds cancellation's uncaptured decision through Mark paid, leaving no captured canceled payment", async () => {
  const w = world()
  w.pauseCancel()
  const cancel = w.cancel()
  await w.firstRead.promise
  const capture = w.capture().then(() => null, (error) => error)
  await Promise.race([capture, w.lockBlocked.promise])
  w.resumeRead.resolve()
  await cancel
  const refused = await capture
  expect(w.order.status).toBe("canceled")
  expect(w.payment.captures).toHaveLength(0)
  expect(refused).toMatchObject({ message: expect.stringContaining("canceled") })
})

it("waits for an allocated refund and refuses cancellation after its provisional row is removed on dispatch failure", async () => {
  const w = world("pp_cashapp_default", 100)
  await w.capture()
  w.failRefund()
  const refund = w.refund().then(() => null, (error) => error)
  await w.refundCommitted.promise
  const cancellation = w.cancel().then(() => null, (error) => error)
  await Promise.race([cancellation, w.lockBlocked.promise])
  const statusWhileRefundPending = w.order.status
  w.resumeRefund.resolve()
  expect(await refund).toMatchObject({ message: "refund dispatch refused" })
  expect(await cancellation).toMatchObject({ message: "Refund the captured payment first (Refund form), then cancel." })
  expect(statusWhileRefundPending).toBe("pending")
  expect(w.order.status).toBe("pending")
  expect(w.payment.refunds).toEqual([])
})

it("waits for a confirmed allocated refund then refuses to refund the remaining cash", async () => {
  const w = world("pp_cashapp_default", 100)
  await w.capture()
  const refund = w.refund()
  await w.refundCommitted.promise
  const cancel = w.cancel().then(() => null, (error) => error)
  await Promise.race([cancel, w.lockBlocked.promise])
  const statusWhileRefundPending = w.order.status
  w.resumeRefund.resolve()
  await refund
  expect(await cancel).toMatchObject({ message: "Refund the captured payment first (Refund form), then cancel." })
  expect(statusWhileRefundPending).toBe("pending")
  expect(w.order.status).toBe("pending")
  expect(w.payment.refunds.map((row) => row.amount)).toEqual([10])
  expect(w.providerRefund).toHaveBeenCalledTimes(1)
})

it.each(["intent only", "provisional row", "wrong acknowledgement", "orphaned row", "other payment"])("refuses cancellation with an unconfirmed refund: %s", async (state) => {
  const w = world("pp_cashapp_default", 100)
  await w.capture()
  const operation = { key: "pending_key", request: "digest", credit_cents: 1000 }
  if (state !== "orphaned row") w.payment.metadata.staff_refund_operations = {
    pending_key: { request: "digest", credit_cents: 1000, ...(state === "wrong acknowledgement" ? { refund_id: "different_refund" } : {}) },
  }
  if (["provisional row", "wrong acknowledgement", "orphaned row"].includes(state)) {
    w.payment.refunds.push({ id: "pending_refund", amount: 10, raw_amount: { value: "10", precision: 20 }, metadata: { staff_refund_operation: operation } })
  }
  if (state === "other payment") {
    w.order.payment_collections.push({ ...w.collection, id: "pc_other", payments: [{ ...w.payment, id: "pay_other", provider_id: "pp_other_default", captured_at: null, captures: [] }] })
    w.payment.metadata = {}
  }
  await expect(w.cancel()).rejects.toMatchObject({ message: "Refund the captured payment first (Refund form), then cancel." })
  expect(w.order.status).toBe("pending")
})

it("ignores a cleared intent only when no captured balance remains", async () => {
  const w = world()
  w.payment.metadata.staff_refund_operations = { cleared_key: { cleared: true } }
  await w.cancel()
  expect(w.order.status).toBe("canceled")
  expect(w.providerRefund).not.toHaveBeenCalled()
})

it("re-reads captures and refuses cancellation when Mark paid wins", async () => {
  const w = world()
  w.holdCapture()
  const capture = w.capture()
  await w.captureStarted.promise
  const cancel = w.cancel().then(() => null, (error) => error)
  await Promise.race([cancel, w.lockBlocked.promise])
  w.resumeCapture.resolve()
  await capture
  expect(await cancel).toMatchObject({ message: "Refund the captured payment first (Refund form), then cancel." })
  expect(w.order.status).toBe("pending")
  expect(w.payment.captures).toHaveLength(1)
  expect(w.payment.refunds).toEqual([])
  expect(w.providerRefund).not.toHaveBeenCalled()
})

it.each(["pp_cashapp_default", "pp_other_default"])("refuses captured money for %s without calling a refund provider", async (provider) => {
  const w = world(provider, 100)
  // Partial captures do not set captured_at.
  w.payment.captures.push({ id: "capt_partial", amount: 50, raw_amount: { value: "50", precision: 20 } })
  await expect(w.cancel()).rejects.toMatchObject({ message: "Refund the captured payment first (Refund form), then cancel." })
  expect(w.order.status).toBe("pending")
  expect(w.payment.refunds).toEqual([])
  expect(w.providerRefund).not.toHaveBeenCalled()
})

it("checks captured money on other payments and collections", async () => {
  const w = world()
  w.order.payment_collections.push({ ...w.collection, id: "pc_other", payments: [{ ...w.payment, id: "pay_other", provider_id: "pp_other_default", captures: [{ id: "capt_other", amount: 20 }] }] })
  await expect(w.cancel()).rejects.toMatchObject({ message: "Refund the captured payment first (Refund form), then cancel." })
  expect(w.order.status).toBe("pending")
  expect(w.providerRefund).not.toHaveBeenCalled()
})

it("permits native cancellation for an uncaptured authorization", async () => {
  const w = world("pp_other_default")
  await w.cancel()
  expect(w.order.status).toBe("canceled")
  expect(w.payment.canceled_at).not.toBeNull()
  expect(w.payment.refunds).toEqual([])
  expect(w.providerRefund).not.toHaveBeenCalled()
})

it("permits cancellation only after the Refund form confirms the full captured balance", async () => {
  const w = world("pp_other_default", 100)
  w.payment.captures.push({ id: "capt_a", amount: 100, raw_amount: { value: "100", precision: 20 } })
  await w.refund(100, false)
  expect(w.transactions.filter((row) => row.reference === "refund")).toHaveLength(1)
  const publications = w.publication.mock.calls.length
  await w.cancel()
  expect(w.order.status).toBe("canceled")
  expect(w.payment.refunds.map((row) => row.amount)).toEqual([100])
  expect(w.providerRefund).toHaveBeenCalledTimes(1)
  expect(publications).toBeGreaterThan(0)
})

it.each([
  ["core", "cancel"], ["core", "capture"], ["crypto", "cancel"], ["crypto", "capture"],
  ["collection", "cancel"], ["collection", "capture"],
])("serializes %s capture against cancellation when %s wins", async (rail, winner) => {
  const w = world(rail === "crypto" ? "pp_crypto_default" : "pp_other_default", 100)
  const capturePayment = () => rail === "crypto" ? w.cryptoCapture() : w.coreCapture(rail === "collection")
  if (winner === "cancel") {
    w.pauseCancel()
    const cancel = w.cancel()
    await w.firstRead.promise
    const capture = capturePayment().then(() => null, (error) => error)
    await Promise.race([capture, w.lockBlocked.promise])
    w.resumeRead.resolve()
    await cancel
    expect(await capture).toMatchObject({ message: expect.stringContaining("canceled") })
    expect(w.order.status).toBe("canceled")
    expect(w.payment.captures).toEqual([])
    expect(w.providerCapture).not.toHaveBeenCalled()
  } else {
    w.holdCapture()
    const capture = capturePayment()
    await w.captureStarted.promise
    const cancel = w.cancel().then(() => null, (error) => error)
    const first = await Promise.race([cancel.then(() => "cancel"), w.lockBlocked.promise.then(() => "blocked")])
    w.resumeCapture.resolve()
    await capture
    expect(first).toBe("blocked")
    expect(await cancel).toMatchObject({ message: "Refund the captured payment first (Refund form), then cancel." })
    expect(w.order.status).toBe("pending")
    expect(w.payment.captures).toHaveLength(1)
  }
  expect(w.payment.refunds).toEqual([])
  expect(w.providerRefund).not.toHaveBeenCalled()
})

it("does not treat an unrecognised native refund row as proof that captured money was returned, and says why", async () => {
  const w = world("pp_other_default", 100)
  w.payment.captures.push({ id: "capt_a", amount: 100, raw_amount: { value: "100", precision: 20 } })
  w.payment.refunds.push({ id: "refund_without_ack", amount: 100, raw_amount: { value: "100", precision: 20 } })
  await expect(w.cancel()).rejects.toMatchObject({ code: "refund_unrecognised",
    message: expect.stringContaining("refund record that was not made through the Refund form") })
  expect(w.order.status).toBe("pending")
  expect(w.providerRefund).not.toHaveBeenCalled()
})

const legacyFacts = { custom_display_id: "1042", metadata: { legacy_order_number: "1042", legacy_order_id: "convex_order_1" } }

it("treats an importer refund row on a verified import as settled evidence", async () => {
  const w = world("pp_other_default", 100)
  Object.assign(w.order, legacyFacts)
  w.payment.captures.push({ id: "capt_a", amount: 100, raw_amount: { value: "100", precision: 20 } })
  w.payment.refunds.push({ id: "ref_import", amount: 100, raw_amount: { value: "100", precision: 20 }, created_by: "convex-import" })
  await w.cancel()
  expect(w.order.status).toBe("canceled")
  expect(w.providerRefund).not.toHaveBeenCalled()
})

it.each([
  ["an importer row on an order that is not a verified import", {}, "convex-import"],
  ["legacy metadata alone, without the server-owned number", { metadata: legacyFacts.metadata }, "convex-import"],
  ["a verified import with a row another writer made", legacyFacts, "staff_other"],
])("refuses %s as an unrecognised refund record", async (_name, facts, createdBy) => {
  const w = world("pp_other_default", 100)
  Object.assign(w.order, facts)
  w.payment.captures.push({ id: "capt_a", amount: 100, raw_amount: { value: "100", precision: 20 } })
  w.payment.refunds.push({ id: "ref_import", amount: 100, raw_amount: { value: "100", precision: 20 }, created_by: createdBy })
  await expect(w.cancel()).rejects.toMatchObject({ code: "refund_unrecognised" })
  expect(w.order.status).toBe("pending")
})

it("refunds the exact sub-cent remainder on the final whole-cent refund, then cancels and releases stock (PS8 b)", async () => {
  // A 20% promotion on $12.99 plus $12.99 shipping keeps a $23.382 total; Mark paid captures the native amount.
  const w = world("pp_other_default", 23.382)
  w.order.items = [{ id: "item_a", quantity: 1, detail: { quantity: 1, fulfilled_quantity: 0 } }] as never
  w.reservations.push({ id: "res_a", line_item_id: "item_a" })
  w.payment.captures.push({ id: "capt_a", amount: 23.382, raw_amount: { value: "23.382", precision: 20 } })
  await w.refund(23.38, false)
  expect(w.payment.refunds.map((row) => row.amount)).toEqual([23.382])
  expect(w.transactions.filter((row) => row.reference === "refund").map((row) => Number(row.amount))).toEqual([-23.382])
  await w.cancel()
  expect(w.order.status).toBe("canceled")
  expect(w.reservations).toEqual([])
  expect(w.payment.refunds).toHaveLength(1)
  expect(w.providerRefund).toHaveBeenCalledTimes(1)
})

it("caps a final refund that rounds above a sub-cent capture at the exact remainder", async () => {
  const w = world("pp_other_default", 23.386)
  w.payment.captures.push({ id: "capt_a", amount: 23.386, raw_amount: { value: "23.386", precision: 20 } })
  await w.refund(23.39, false)
  expect(w.payment.refunds.map((row) => row.amount)).toEqual([23.386])
  await w.cancel()
  expect(w.order.status).toBe("canceled")
  expect(w.providerRefund).toHaveBeenCalledTimes(1)
})

it("refuses a final refund whose sub-cent remainder rounds to a different cent and names the amount to enter", async () => {
  const w = world("pp_other_default", 23.386)
  w.payment.captures.push({ id: "capt_a", amount: 23.386, raw_amount: { value: "23.386", precision: 20 } })
  await expect(w.refund(23.38, false)).rejects.toMatchObject({ code: "refund_not_started", message: expect.stringContaining("23.39") })
  expect(w.payment.refunds).toEqual([])
  expect(w.providerRefund).not.toHaveBeenCalled()
  expect(w.payment.metadata.staff_refund_operations).toBeUndefined()
  await w.refund(23.39, false)
  expect(w.payment.refunds.map((row) => row.amount)).toEqual([23.386])
})

it("settles two captures of 10.004 by entering 20.01, then cancels", async () => {
  const w = world("pp_other_default", 20.008)
  w.payment.captures.push({ id: "capt_a", amount: 10.004, raw_amount: { value: "10.004", precision: 20 } },
    { id: "capt_b", amount: 10.004, raw_amount: { value: "10.004", precision: 20 } })
  await expect(w.refund(20, false)).rejects.toMatchObject({ code: "refund_not_started", message: expect.stringContaining("Enter 20.01") })
  expect(w.payment.refunds).toEqual([])
  expect(w.providerRefund).not.toHaveBeenCalled()
  await w.refund(20.01, false, "refund_operation_2")
  expect(w.payment.refunds.map((row) => row.amount)).toEqual([20.008])
  await w.cancel()
  expect(w.order.status).toBe("canceled")
  expect(w.providerRefund).toHaveBeenCalledTimes(1)
})

it("settles two captures of 10.004 in two refunds: 19.99 then the 0.02 it names", async () => {
  const w = world("pp_other_default", 20.008)
  w.payment.captures.push({ id: "capt_a", amount: 10.004, raw_amount: { value: "10.004", precision: 20 } },
    { id: "capt_b", amount: 10.004, raw_amount: { value: "10.004", precision: 20 } })
  await w.refund(19.99, false, "refund_operation_a")
  await expect(w.refund(0.01, false, "refund_operation_b")).rejects.toMatchObject({ code: "refund_not_started", message: expect.stringContaining("Enter 0.02") })
  await w.refund(0.02, false, "refund_operation_c")
  expect(w.payment.refunds.map((row) => row.amount)).toEqual([19.99, 0.018])
  await w.cancel()
  expect(w.order.status).toBe("canceled")
})

it("settles a pre-existing 0.002 residue by entering 0.01, then cancels", async () => {
  const w = world("pp_other_default", 23.382)
  w.order.summary.pending_difference = 0
  w.payment.captures.push({ id: "capt_a", amount: 23.382, raw_amount: { value: "23.382", precision: 20 } })
  // A 23.38 refund recorded through the Refund form before the settle rule existed.
  const old = { key: "old_key", request: "old_request", credit_cents: 0 }
  w.payment.refunds.push({ id: "ref_1", amount: 23.38, raw_amount: { value: "23.38", precision: 20 }, metadata: { staff_refund_operation: old } })
  w.payment.metadata.staff_refund_operations = { old_key: { request: old.request, credit_cents: 0, refund_id: "ref_1" } }
  w.transactions.push({ id: "trx_old", order_id: "order_a", reference: "refund", reference_id: "ref_1", amount: -23.38 })
  await expect(w.cancel()).rejects.toMatchObject({ code: "refund_required",
    message: "Enter 0.01 in the Refund form to settle the remaining fraction of a cent, then cancel." })
  await w.refund(0.01, false, "refund_operation_residue")
  expect(w.payment.refunds.map((row) => row.amount)).toEqual([23.38, 0.002])
  // The residue refund writes its exact 0.002 credit line (sub-cent settle design).
  const residue = w.payment.refunds[1]
  expect(w.creditLines).toEqual([expect.objectContaining({ reference: "refund", reference_id: residue.id, amount: "0.002" })])
  await w.cancel()
  expect(w.order.status).toBe("canceled")
})

it("keeps a non-final whole-cent refund exact and refuses cancellation while money is held", async () => {
  const w = world("pp_other_default", 23.382)
  w.payment.captures.push({ id: "capt_a", amount: 23.382, raw_amount: { value: "23.382", precision: 20 } })
  await w.refund(10, false)
  expect(w.payment.refunds.map((row) => row.amount)).toEqual([10])
  await expect(w.cancel()).rejects.toMatchObject({ code: "refund_required" })
  expect(w.order.status).toBe("pending")
})

it("refuses cancellation until an acknowledged refund's credit line is repaired", async () => {
  const w = world("pp_other_default", 100)
  w.payment.captures.push({ id: "capt_a", amount: 100, raw_amount: { value: "100", precision: 20 } })
  // Fully paid: the refund needs a credit line on the order.
  w.order.summary.pending_difference = 0
  w.failCredit()
  await expect(w.refund(100, false)).rejects.toMatchObject({ message: "credit line write failed" })
  expect(Object.values(w.payment.metadata.staff_refund_operations)).toEqual([expect.objectContaining({ refund_id: "ref_1" })])
  expect(w.creditLines).toEqual([])

  await expect(w.cancel()).rejects.toMatchObject({ code: "refund_bookkeeping_incomplete" })
  expect(w.order.status).toBe("pending")

  await w.refund(100, false)
  expect(w.creditLines).toEqual([expect.objectContaining({ reference: "refund", reference_id: "ref_1", amount: 100 })])
  await w.cancel()
  expect(w.order.status).toBe("canceled")
  expect(w.providerRefund).toHaveBeenCalledTimes(1)
})

it("refuses cancellation while an acknowledged refund has no order transaction", async () => {
  const w = world("pp_other_default", 100)
  w.payment.captures.push({ id: "capt_a", amount: 100, raw_amount: { value: "100", precision: 20 } })
  await w.refund(100, false)
  w.transactions.splice(0, w.transactions.length)
  await expect(w.cancel()).rejects.toMatchObject({ code: "refund_bookkeeping_incomplete" })
  expect(w.order.status).toBe("pending")
  await w.refund(100, false)
  expect(w.transactions.filter((row) => row.reference === "refund")).toHaveLength(1)
  await w.cancel()
  expect(w.order.status).toBe("canceled")
  expect(w.providerRefund).toHaveBeenCalledTimes(1)
})
