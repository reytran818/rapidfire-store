// Run the real workflow engine and native order-transaction step, including compensation.
// Capture and the order-link read use a fixture; capture itself remains irreversible.
jest.mock("@medusajs/medusa/core-flows", () => {
  const { createWorkflow, createStep, StepResponse, WorkflowResponse, transform } = require("@medusajs/framework/workflows-sdk")
  const core = require("node:path").dirname(require.resolve("@medusajs/core-flows"))
  const { addOrderTransactionStep } = jest.requireActual(`${core}/order/steps/add-order-transaction.js`)
  const { useQueryGraphStep } = jest.requireActual(`${core}/common/steps/use-query-graph.js`)
  const { capturePaymentStep } = jest.requireActual(`${core}/payment/steps/capture-payment.js`)
  const capture = createStep("test-native-cashapp-capture", async (input: { payment_id: string; captured_by: string }, { container }: any) => {
    const payment = await container.resolve("captureFixture").capture(input)
    return new StepResponse(payment)
  })
  return {
    addOrderTransactionStep,
    useQueryGraphStep,
    capturePaymentStep,
    capturePaymentWorkflow: createWorkflow("test-native-cashapp-capture-workflow", (input: any) => {
      const payment = capture(input)
      const transactions = transform({ payment }, ({ payment }: any) => payment.captures.map((row: any) => ({
        order_id: payment.order_id, amount: row.raw_amount ?? row.amount, currency_code: payment.currency_code,
        reference: "capture", reference_id: row.id,
      })))
      addOrderTransactionStep(transactions)
      return new WorkflowResponse(payment)
    }),
  }
})

import { createMedusaContainer, ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { captureCashAppPaymentWorkflow } from "../workflows/capture-cashapp-payment"
import { memoryCashAppLedger } from "./fake-ledger"

it("keeps the used transfer through audit failure and compensation, refuses another payment, then repairs the captured retry", async () => {
  const { ledger, rows, events } = memoryCashAppLedger()
  const payments = new Map(["pay_a", "pay_b"].map((id) => [id, {
    id, provider_id: "pp_cashapp_default", amount: 56.99, currency_code: "usd",
    payment_session_id: `ps_${id}`, payment_collection_id: `pc_${id}`,
    data: { reference: id === "pay_a" ? "RF-7K2Q" : "RF-8K2Q" },
    captured_at: null as string | null, captures: [] as Array<{ id: string; created_by: string; amount: number }>,
    payment_collection: { order: { id: `order_${id}` } },
  }]))
  let nativeCaptures = 0
  let transactionSeq = 0
  const transactions: Array<Record<string, any>> = []
  const scope = createMedusaContainer()
  scope.register("cashAppLedger", { resolve: () => ledger } as never)
  scope.register(ContainerRegistrationKeys.QUERY, { resolve: () => ({
    graph: async ({ entity, filters }: { entity: string; filters: { id: string } }) => ({
      data: entity === "payment" ? [payments.get(filters.id)] : [{
        id: filters.id, status: "pending", created_at: "2026-10-10T12:00:00Z", fulfillments: [],
      }],
    }),
  }) } as never)
  scope.register(Modules.PAYMENT, { resolve: () => ({
    retrievePayment: async (id: string) => payments.get(id),
    capturePayment: async ({ payment_id }: { payment_id: string }) => payments.get(payment_id),
  }) } as never)
  scope.register(Modules.EVENT_BUS, { resolve: () => ({ emit: async () => undefined, clearGroupedEvents: async () => undefined, releaseGroupedEvents: async () => undefined }) } as never)
  scope.register(Modules.ORDER, { resolve: () => ({
    listOrderTransactions: async ({ $or }: { $or: Array<Record<string, unknown>> }) =>
      transactions.filter((row) => $or.some((match) => Object.entries(match).every(([key, value]) => row[key] === value))),
    addOrderTransactions: async (rows: Array<Record<string, unknown>>) => {
      const added = rows.map((row) => ({ ...row, id: `otrx_${++transactionSeq}` }))
      transactions.push(...added)
      return added
    },
    deleteOrderTransactions: async (ids: string[]) => {
      for (let i = transactions.length - 1; i >= 0; i--) {
        if (ids.includes(transactions[i].id)) transactions.splice(i, 1)
      }
    },
  }) } as never)
  scope.register("captureFixture", { resolve: () => ({ capture: async (input: { payment_id: string; captured_by: string }) => {
    const payment = payments.get(input.payment_id)!
    payment.captured_at = "2026-10-10T12:00:00Z"
    payment.captures.push({ id: `capt_${++nativeCaptures}`, created_by: input.captured_by, amount: payment.amount })
    return { ...payment, order_id: payment.payment_collection.order.id }
  } }) } as never)
  const createEvent = ledger.createCashAppPaymentEvents
  ledger.createCashAppPaymentEvents = jest.fn().mockRejectedValueOnce(new Error("audit unavailable")).mockImplementation(createEvent)
  const input = { payment_id: "pay_a", amount_received: "56.99", cashapp_txn_id: "#d1", actor_id: "staff_original", note: "Verified transfer" }
  const failed = await captureCashAppPaymentWorkflow(scope).run({ input, throwOnError: false })
  expect(failed.errors).toEqual([expect.objectContaining({ error: expect.objectContaining({ message: "audit unavailable" }) })])
  expect(nativeCaptures).toBe(1)
  // Native capture survives compensation, but its order transaction is rolled back.
  expect(transactions).toHaveLength(0)
  expect(rows.find((r) => r.payment_id === "pay_a")?.cashapp_txn_id).toBe("D1")
  const reused = await captureCashAppPaymentWorkflow(scope).run({ input: { ...input, payment_id: "pay_b" }, throwOnError: false })
  expect(reused.errors[0]).toMatchObject({ error: { message: expect.stringContaining("already used") } })
  expect(nativeCaptures).toBe(1)
  await captureCashAppPaymentWorkflow(scope).run({ input: { ...input, actor_id: "staff_retry", note: "Retry" } })
  await captureCashAppPaymentWorkflow(scope).run({ input: { ...input, actor_id: "staff_retry", note: "Retry" } })
  expect(nativeCaptures).toBe(1)
  expect(rows.find((r) => r.payment_id === "pay_a")).toMatchObject({ cashapp_txn_id: "D1", captured_by: "staff_original", staff_note: "Verified transfer" })
  expect(events.filter((e) => e.action === "marked_paid")).toHaveLength(1)
  expect(transactions).toEqual([expect.objectContaining({
    order_id: "order_pay_a", amount: 56.99, currency_code: "usd", reference: "capture", reference_id: "capt_1",
  })])
})
