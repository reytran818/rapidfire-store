// Keep the installed cancellation workflow and reservation steps, with synthetic module persistence.
// Refund credit lines do not affect this uncaptured-payment recovery sequence.
jest.mock(require("node:path").join(require("node:path").dirname(require.resolve("@medusajs/core-flows")), "order/workflows/payments/create-order-refund-credit-lines.js"), () => {
  const { createWorkflow, WorkflowResponse } = require("@medusajs/framework/workflows-sdk")
  return { createOrderRefundCreditLinesWorkflow: createWorkflow("test-recovery-credit-lines", () => new WorkflowResponse(undefined)) }
})
jest.mock("@medusajs/medusa/core-flows", () => {
  const core = require("node:path").dirname(require.resolve("@medusajs/core-flows"))
  return jest.requireActual(`${core}/order/workflows/cancel-order.js`)
})

import { ContainerRegistrationKeys, createMedusaContainer, Modules } from "@medusajs/framework/utils"
import { POST } from "../../../api/admin/cashapp/auto-cancel/route"
import { cancelUnpaidCashAppOrderWorkflow } from "../workflows/cancel-unpaid-cashapp-order"
import { memoryCashAppLedger } from "./fake-ledger"

jest.setTimeout(30_000)

const NOW = new Date("2026-11-16T12:00:00Z")
const CREATED = new Date("2026-11-15T12:00:00Z")

function world(finished: number, pending: number) {
  const scope = createMedusaContainer()
  const { ledger } = memoryCashAppLedger()
  const payments = Array.from({ length: finished + pending }, (_, i) => ({
    id: `pay_${String(i).padStart(4, "0")}`, provider_id: "pp_cashapp_default", amount: 10,
    currency_code: "usd", created_at: CREATED, captured_at: null, canceled_at: i < finished ? NOW : null as Date | null,
    payment_session_id: `ps_${i}`, payment_collection_id: `pc_${i}`, data: { reference: `RF-${i}` },
    captures: [], refunds: [], payment_collection: { order: { id: `order_${i}` } },
  }))
  const orders = payments.map((payment, i) => ({
    id: `order_${i}`, status: i < finished ? "canceled" : "pending", created_at: CREATED,
    items: [{ id: `item_${i}` }], fulfillments: [], payment_collections: [{ id: `pc_${i}`, payments: [payment] }],
  }))
  const reservations = new Set(orders.slice(finished).map((o) => o.items[0].id))
  let failOrderCancel = false
  const listPayments = jest.fn(async (filter: any, config: any) => {
    const rows = payments.filter((payment) => {
      if (filter.canceled_at === null) return payment.canceled_at === null
      if (!payment.canceled_at || payment.created_at < filter.created_at.$gte) return false
      return !filter.$or || filter.$or.some((part: any) =>
        part.created_at?.$gt ? payment.created_at > part.created_at.$gt :
          payment.created_at.getTime() === new Date(part.created_at).getTime() && payment.id > part.id.$gt
      )
    }).sort((a, b) => a.created_at.getTime() - b.created_at.getTime() || a.id.localeCompare(b.id))
    return rows.slice(config.skip ?? 0, (config.skip ?? 0) + config.take).map((p) => structuredClone(p))
  })
  const services: Record<string, unknown> = {
    [ContainerRegistrationKeys.LOGGER]: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    [Modules.LOCKING]: { execute: async (_key: unknown, fn: () => Promise<unknown>) => fn() },
    cashAppLedger: ledger,
    [ContainerRegistrationKeys.QUERY]: { graph: async ({ entity, filters }: any) => ({
      data: structuredClone((entity === "payment" ? payments : orders).filter((row) => row.id === filters.id)),
    }) },
    [Modules.PAYMENT]: {
      listPayments,
      cancelPayment: async (id: string) => {
        const payment = payments.find((p) => p.id === id)!
        payment.canceled_at = NOW
        return structuredClone(payment)
      },
      listPaymentCollections: async ({ id }: any) => id.map((value: string) => ({ id: value })),
      updatePaymentCollections: async (rows: unknown) => rows,
    },
    [Modules.ORDER]: {
      listOrders: async ({ id }: any) => structuredClone(orders.filter((o) => [id].flat().includes(o.id))),
      cancel: async (ids: string[]) => {
        if (failOrderCancel) throw new Error("Synthetic failure after payment cancellation")
        const rows = orders.filter((o) => ids.includes(o.id))
        rows.forEach((o) => { o.status = "canceled" })
        return structuredClone(rows)
      },
    },
    [Modules.INVENTORY]: {
      listReservationItems: async ({ line_item_id }: any) => [...reservations].filter((id) => line_item_id.includes(id)).map((id) => ({ id: `res_${id}`, line_item_id: id })),
      deleteReservationItemsByLineItem: async (ids: string[]) => ids.forEach((id) => reservations.delete(id)),
      restoreReservationItemsByLineItem: async (ids: string[]) => ids.forEach((id) => reservations.add(id)),
    },
    [Modules.EVENT_BUS]: { emit: async () => undefined, clearGroupedEvents: async () => undefined, releaseGroupedEvents: async () => undefined },
  }
  for (const [key, service] of Object.entries(services)) scope.register(key, { resolve: () => service } as never)
  const run = async (dryRun = false) => {
    let result: any
    await POST({ scope, auth_context: { actor_id: "staff_test", actor_type: "user" }, body: { dry_run: dryRun } } as never,
      { json: (body: unknown) => { result = body } } as never)
    return result
  }
  return { scope, payments, orders, reservations, listPayments, run, fail: (value: boolean) => { failOrderCancel = value } }
}

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "setTimeout", "performance", "queueMicrotask"] })
  jest.setSystemTime(NOW)
})
afterEach(() => jest.useRealTimers())

it("recovers an interrupted native cancellation beyond 500 finished orders through the admin route", async () => {
  const w = world(500, 1)
  w.fail(true)
  const failed = await cancelUnpaidCashAppOrderWorkflow(w.scope).run({ input: { payment_id: "pay_0500", auto: true }, throwOnError: false })
  expect(failed.errors).toEqual([expect.objectContaining({ error: expect.objectContaining({ message: expect.stringContaining("Synthetic failure") }) })])
  expect(w.payments[500].canceled_at).toEqual(NOW)
  expect(w.orders[500].status).toBe("pending")
  expect(w.reservations.has("item_500")).toBe(true)
  w.fail(false)
  const summary = await w.run()
  expect(summary.errors).toEqual([])
  expect(summary.canceled).toEqual([expect.objectContaining({ order_id: "order_500", reason: "payment_canceled" })])
  expect(w.orders[500].status).toBe("canceled")
  expect(w.reservations.size).toBe(0)
  expect(w.listPayments).toHaveBeenCalledWith(expect.objectContaining({ canceled_at: { $ne: null } }), {
    select: ["id", "created_at"], take: 500, order: { created_at: "ASC", id: "ASC" },
  })
  expect((await w.run()).canceled).toEqual([])
})

it("keeps the cancellation limit separate from paged candidate coverage and supports dry runs", async () => {
  const w = world(1000, 51)
  for (const payment of w.payments) payment.canceled_at = NOW
  expect((await w.run(true)).canceled).toHaveLength(50)
  expect(w.reservations.size).toBe(51)
  expect((await w.run()).canceled).toHaveLength(50)
  expect(w.reservations.size).toBe(1)
  expect((await w.run()).canceled).toHaveLength(1)
  expect(w.reservations.size).toBe(0)
})
