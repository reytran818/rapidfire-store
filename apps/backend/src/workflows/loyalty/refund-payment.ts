import { createHash } from "node:crypto"
import type { IPaymentModuleService, IOrderModuleService, ILockingModule, MedusaContainer, PaymentDTO, RefundDTO } from "@medusajs/framework/types"
import { ChangeActionType, MathBN, MedusaError, Modules, OrderChangeStatus, OrderChangeType, PaymentEvents } from "@medusajs/framework/utils"
import { toCents } from "../../modules/affiliate/lib/money"
import { acquireLockStep, addOrderTransactionStep, emitEventStep, releaseLockStep } from "@medusajs/medusa/core-flows"
import { createStep, createWorkflow, StepResponse, WorkflowResponse, transform } from "@medusajs/framework/workflows-sdk"
import { STAFF_MODULE } from "../../modules/staff"
import type StaffModuleService from "../../modules/staff/service"
import { reconcileOrderRewards } from "../../lib/loyalty/earning"
import { loadRewardsOrder, orderMoney } from "../../lib/loyalty/order-load"
import type { RefundAllocation } from "../../modules/loyalty/lib/refund-allocation"
import { prepareAllocatedRefund, recordRefundAllocation, type AllocatedRefundInput } from "../../lib/loyalty/refund"
import { withOrderPaymentLocks } from "./order-payment-lock"
import { refundCeilingCents } from "../../modules/loyalty/lib/refund-ceiling"
import { isLegacyOrder } from "../../lib/email/order-view"
import { CRYPTO_PAYMENT_PROVIDER_ID } from "../../lib/crypto-payments"

type RefundOperationInput = AllocatedRefundInput & { order_id: string; operation_key?: string }
// credit_amount is set only when a settled sub-cent refund stores an amount other than the whole cents entered:
// the credit line then carries that exact amount so the order summary balances. Otherwise credit_cents / 100.
// It is stored as an exact decimal string (a JS number keeps only ~16 digits; Medusa keeps 20 decimals). Older
// intents may hold a number, which is read as is.
type Operation = { request: string; credit_cents: number; credit_amount?: string | number; refund_id?: string }
// Settled refunds carry exact decimal strings end to end; ordinary whole-cent refunds stay numbers.
type Money = string | number
const isSettledIntent = (row: Operation | undefined) => !!row && row.credit_amount !== undefined && row.credit_amount !== null
const creditAmountOf = (row: { credit_cents?: unknown; credit_amount?: unknown }): Money => {
  if (typeof row.credit_amount === "string" && row.credit_amount.trim() !== "") return MathBN.convert(row.credit_amount).toFixed()
  if (typeof row.credit_amount === "number" && Number.isFinite(row.credit_amount)) return row.credit_amount
  return (Number(row.credit_cents) || 0) / 100
}
// A cleared key stays as a tombstone so a late or repeated request with it cannot start a new provider refund.
type StoredOperation = Operation & { cleared?: boolean }
type StoredRefund = RefundDTO & { metadata?: Record<string, unknown> | null }
type StoredPayment = Omit<PaymentDTO, "refunds"> & { metadata?: Record<string, unknown> | null; refunds?: StoredRefund[] }
const OPERATION = "staff_refund_operation"
// Error code the admin form reads to offer "Clear unconfirmed refund".
const UNCONFIRMED = "refund_unconfirmed"
// A native row carries the key but the acknowledgement is missing: the form offers "Finish recorded refund".
const RECORDED_UNCONFIRMED = "refund_recorded_unconfirmed"
const hashKey = (operationKey: string) => createHash("sha256").update(operationKey).digest("hex")
// Payment updates deep-merge JSON, so a cleared intent is stored as the tombstone { cleared: true }, which is not live.
const storedOperations = (payment: { metadata?: Record<string, unknown> | null }) =>
  (payment.metadata?.staff_refund_operations ?? {}) as Record<string, StoredOperation | null>
const liveOperations = (payment: { metadata?: Record<string, unknown> | null }) => Object.fromEntries(
  Object.entries(storedOperations(payment)).filter(([, row]) => !!row && !row.cleared),
) as Record<string, Operation>
const nativeRowOf = (payment: StoredPayment, key: string) =>
  (payment.refunds ?? []).find((refund) => (refund.metadata?.[OPERATION] as { key?: string } | undefined)?.key === key)

// Native cancellation (refundCapturedPaymentsWorkflow) refunds MathBN.sub(sum(captures), sum(refunds)) per payment,
// unrounded. Read the same raw values so a residue smaller than a cent is still seen as money held.
const exactAmount = (row: { amount?: unknown; raw_amount?: unknown }) => MathBN.convert((row.raw_amount ?? row.amount ?? 0) as never)
const exactBalance = (payment: StoredPayment) => MathBN.sub(
  (payment.captures ?? []).reduce((sum, row) => MathBN.add(sum, exactAmount(row as never)), MathBN.convert(0)),
  (payment.refunds ?? []).reduce((sum, row) => MathBN.add(sum, exactAmount(row as never)), MathBN.convert(0)),
)

/**
 * PS8 option (b), COO default for launch 2026-11-18. The form takes whole cents, but captures can hold sub-cent
 * amounts (23.382, or two partial captures of 10.004). The over-refund check and the settle rule use ONE number: the
 * exact unrounded remaining balance (captures minus refunds), rounded once. The most that may be entered is that
 * balance in cents, or 0.01 when a positive balance is under half a cent. When what would be left after the refund is
 * under one cent either way, the exact remainder is refunded instead, so the payment ends at exactly zero; that is
 * accepted only for the one whole-cent amount the remainder rounds to (the ceiling), otherwise staff are told it.
 * From any positive balance, entering the ceiling ends it at exactly zero.
 */
export function planWholeCentRefund(remaining: ReturnType<typeof MathBN.convert>, amount: number):
  { refund_amount: Money; ceiling_cents: number } | { refused: string } {
  const cents = toCents(amount)
  const positive = MathBN.gt(remaining, 0)
  // The admin Refund form uses the same helper, so its limit always equals this ceiling.
  const ceiling = refundCeilingCents(remaining.toString())
  const enter = `Enter ${(ceiling / 100).toFixed(2)} to refund the full remaining amount.`
  if (cents > ceiling) {
    return { refused: ceiling > 0
      ? `You cannot refund more than what is captured on the payment. ${enter}`
      : "You cannot refund more than what is captured on the payment" }
  }
  const leftover = MathBN.sub(remaining, amount)
  const settles = positive && !MathBN.eq(leftover, 0) && MathBN.lt(leftover, 0.01) && MathBN.gt(leftover, -0.01)
  if (!settles) return { refund_amount: amount, ceiling_cents: ceiling }
  if (cents !== ceiling) return { refused: `Less than one cent would be left on this payment. ${enter}` }
  // The exact remainder as a decimal string: toNumber() would keep ~16 digits and leave (or overshoot) a residue
  // such as 1e-20 on a 20-decimal capture, which then blocks cancellation.
  return { refund_amount: remaining.toFixed(), ceiling_cents: ceiling }
}

/** Call inside the order/payment boundary before native cancellation reads payment balances. Cancellation never moves money. */
export async function assertOrderCancellationSafe(container: MedusaContainer, orderId: string, paymentIds: string[]) {
  const service = container.resolve<IPaymentModuleService>(Modules.PAYMENT)
  const orders = container.resolve<IOrderModuleService>(Modules.ORDER)
  const order = await orders.retrieveOrder(orderId, { relations: ["credit_lines"] })
  // The Convex importer books old refunds with refundPaymentWorkflow (created_by "convex-import"), which carries no
  // operation key. On a verified import (server-only facts, never legacy metadata alone) those rows are settled history.
  const verifiedImport = isLegacyOrder({ metadata: order.metadata ?? null, custom_display_id: order.custom_display_id ?? null } as never)
  const acknowledged: { refund_id: string; credit_amount: Money }[] = []
  for (const paymentId of paymentIds) {
    const payment = await service.retrievePayment(paymentId, { relations: ["captures", "refunds"] }) as StoredPayment
    const operations = liveOperations(payment)
    const uncertainIntent = Object.entries(operations).some(([key, operation]) =>
      !operation.refund_id || nativeRowOf(payment, key)?.id !== operation.refund_id
    )
    const keyOf = (refund: StoredRefund) => (refund.metadata?.[OPERATION] as { key?: string } | undefined)?.key
    const unrecognisedRow = (payment.refunds ?? []).some((refund) =>
      !keyOf(refund) && !(verifiedImport && refund.created_by === "convex-import")
    )
    const uncertainRow = (payment.refunds ?? []).some((refund) => {
      const key = keyOf(refund)
      return !!key && operations[key]?.refund_id !== refund.id
    })
    if (uncertainIntent || uncertainRow) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED,
        "Refund the captured payment first (Refund form), then cancel.", UNCONFIRMED)
    }
    if (unrecognisedRow) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED,
        "This payment holds a refund record that was not made through the Refund form, so the store cannot confirm the money was returned. Check the payment with the owner; cancellation is refused.",
        "refund_unrecognised")
    }
    for (const operation of Object.values(operations)) {
      acknowledged.push({ refund_id: operation.refund_id!, credit_amount: creditAmountOf(operation) })
    }
    // Core cancelPaymentStep swallows the crypto provider's refusal (a payment holding a transfer is never canceled),
    // and capture then skips the canceled order, stranding the received coins. Refuse on the provider's own condition.
    const cryptoData = (payment.data ?? {}) as { verification?: unknown; tx?: unknown }
    if (payment.provider_id === CRYPTO_PAYMENT_PROVIDER_ID && !payment.canceled_at && !payment.captured_at
      && !payment.captures?.length && (cryptoData.verification || cryptoData.tx)) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED,
        "Capture the crypto payment first, then refund it through the Refund form, then cancel.", "crypto_capture_required")
    }
    // Partial captures have rows without captured_at. A timestamp without rows is also money held.
    const balance = exactBalance(payment)
    if (MathBN.gt(balance, 0) || (payment.captured_at && !payment.captures?.length)) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, MathBN.lt(balance, 0.01) && MathBN.gt(balance, 0)
        ? "Enter 0.01 in the Refund form to settle the remaining fraction of a cent, then cancel."
        : "Refund the captured payment first (Refund form), then cancel.", "refund_required")
    }
  }
  if (!acknowledged.length) return
  // An acknowledged refund whose order transaction or credit line is missing is repaired only by retrying the same
  // refund, which refuses canceled orders. Refuse cancellation until that bookkeeping is complete.
  const transactions = await orders.listOrderTransactions({
    $or: acknowledged.map((row) => ({ order_id: orderId, reference: "refund", reference_id: row.refund_id })),
  } as never, { select: ["order_id", "reference", "reference_id"] })
  const incomplete = acknowledged.some((row) =>
    !transactions.some((trx) => trx.order_id === orderId && trx.reference === "refund" && trx.reference_id === row.refund_id)
    || (MathBN.gt(row.credit_amount, 0) && !order.credit_lines?.some((line) => line.reference === "refund" && line.reference_id === row.refund_id))
  )
  if (incomplete) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED,
      "A refund's order record is incomplete. Retry that refund from the Refund form to finish it, then cancel.", "refund_bookkeeping_incomplete")
  }
}

// Persist intent before calling the provider. An uncertain call must never become another refund.
const refundPaymentOnce = createStep("refund-payment-once", async (input: RefundOperationInput, { container }) => {
  if (typeof input.operation_key !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(input.operation_key)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "A valid Idempotency-Key is required. Use the Refund allocation form.")
  }
  const key = hashKey(input.operation_key)
  const request = createHash("sha256").update(JSON.stringify([
    input.order_id, input.amount ?? null, input.note ?? null, input.refund_reason_id ?? null,
  ])).digest("hex")
  const service = container.resolve<IPaymentModuleService>(Modules.PAYMENT)
  const payment = await service.retrievePayment(input.payment_id, { relations: ["refunds", "captures"] }) as StoredPayment
  const operations = liveOperations(payment)
  const existing = nativeRowOf(payment, key)
  const operation = operations[key]
  if (!existing && storedOperations(payment)[key]?.cleared) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "This refund request was cleared; start a new refund", "refund_not_started")
  }
  if ((operation && operation.request !== request) || (existing && (existing.metadata?.[OPERATION] as Operation).request !== request)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Idempotency-Key was already used for different refund contents")
  }
  // Native Medusa commits the refund row before calling the provider. Row existence alone is not acknowledgement.
  if (existing && operation?.refund_id !== existing.id) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "A refund has an uncertain outcome. Check the original payment before recording another refund.", RECORDED_UNCONFIRMED)
  }
  if (existing) return new StepResponse({ order_id: input.order_id, payment_id: payment.id, currency_code: payment.currency_code,
    refund_id: existing.id,
    // A settled refund replays its exact stored amount; Number(existing.amount) would round it.
    amount: isSettledIntent(existing.metadata?.[OPERATION] as Operation) ? exactAmount(existing as never).toFixed() : Number(existing.amount),
    credit_amount: creditAmountOf(existing.metadata?.[OPERATION] as Operation) })
  // Also refuse a new key while an earlier provider call has an unknown outcome.
  if (Object.keys(operations).some((pending) => !operations[pending].refund_id || !(payment.refunds ?? []).some((refund) =>
    refund.id === operations[pending].refund_id && (refund.metadata?.[OPERATION] as { key?: string } | undefined)?.key === pending))) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "A refund has an uncertain outcome. Check the original payment before recording another refund.", UNCONFIRMED)
  }
  const amount = input.amount ?? Number(payment.amount)
  const cents = toCents(amount)
  if (!Number.isSafeInteger(cents) || cents <= 0 || Math.abs(amount * 100 - cents) > 1e-7) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Refund amount must be positive whole cents", "refund_not_started")
  }
  const plan = planWholeCentRefund(exactBalance(payment), amount)
  if ("refused" in plan) throw new MedusaError(MedusaError.Types.INVALID_DATA, plan.refused, "refund_not_started")
  const refundAmount = plan.refund_amount
  let prepared: Awaited<ReturnType<typeof prepareAllocatedRefund>>
  try { prepared = await prepareAllocatedRefund(container, input.order_id, { ...input, amount }) } catch (error) {
    if (error instanceof MedusaError && error.type === MedusaError.Types.INVALID_DATA) {
      throw new MedusaError(error.type, error.message, "refund_not_started")
    }
    throw error
  }
  const orders = container.resolve<IOrderModuleService>(Modules.ORDER)
  const order = await orders.retrieveOrder(input.order_id, { select: ["id", "status", "summary"] })
  const summary = order.summary as (typeof order.summary & { raw_pending_difference?: unknown }) | undefined
  const pending = toCents(summary?.pending_difference ?? 0)
  // A residue under half a cent is settled by entering 0.01 but stores an amount worth 0 cents: its credit and
  // allocation follow the stored amount, so they never claim a cent that did not move.
  const storedCents = toCents(refundAmount)
  if (storedCents !== cents && prepared.metadata?.rewards_allocation) {
    prepared = { ...prepared, metadata: { ...prepared.metadata, rewards_allocation: { items_cents: 0, shipping_cents: 0, tax_cents: 0, return_links: [] } } }
  }
  const credit_cents = Math.max(0, storedCents + Math.min(0, pending))
  // A settled refund stores the exact remainder (23.386, or 0.002 for a residue), so its credit line is exact too:
  // min(refund, refund + min(0, exact pending)). The allocation above stays in whole cents.
  const settled = !MathBN.eq(refundAmount, amount)
  const exactPending = MathBN.convert((summary?.raw_pending_difference ?? summary?.pending_difference ?? 0) as never)
  const exactCredit = MathBN.min(refundAmount, MathBN.add(refundAmount, MathBN.min(0, exactPending)))
  const credit_amount: Money = settled ? (MathBN.gt(exactCredit, 0) ? exactCredit.toFixed() : "0") : credit_cents / 100
  if (MathBN.gt(credit_amount, 0) && order.status === "canceled") {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Refund credit cannot be recorded on a canceled order", "refund_not_started")
  }
  const intent: Operation = settled ? { request, credit_cents, credit_amount } : { request, credit_cents }
  const update = { id: payment.id, metadata: { ...payment.metadata, staff_refund_operations: { ...operations, [key]: intent } } }
  await service.updatePayment(update)
  const result = await service.refundPayment({ ...prepared, amount: refundAmount, metadata: { ...prepared.metadata, [OPERATION]: { key, ...intent } } }) as StoredPayment
  const refund = result.refunds?.find((row) => (row.metadata?.[OPERATION] as { key?: string } | undefined)?.key === key)
  if (!refund) throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "Original refund could not be read; check the payment before retrying", UNCONFIRMED)
  // A crash before this write remains uncertain, even if the native row is present. Never retry the provider call.
  const acknowledged = { id: payment.id, metadata: { ...payment.metadata, staff_refund_operations: { ...operations, [key]: { ...intent, refund_id: refund.id } } } }
  await service.updatePayment(acknowledged)
  return new StepResponse({ order_id: input.order_id, payment_id: payment.id, currency_code: payment.currency_code,
    refund_id: refund.id, amount: refundAmount, credit_amount })
})

// Keep completed native credit-line work across later failures. Its refund reference is the durable repair key.
const repairRefundCredit = createStep("repair-refund-credit", async (input: {
  order_id: string; refund_id: string; credit_amount: Money
}, { container }) => {
  if (!MathBN.gt(input.credit_amount ?? 0, 0)) return new StepResponse()
  const service = container.resolve<IOrderModuleService>(Modules.ORDER)
  const order = await service.retrieveOrder(input.order_id, { relations: ["credit_lines"] })
  if (order.credit_lines?.some((line) => line.reference === "refund" && line.reference_id === input.refund_id)) return new StepResponse()
  if (order.status === "canceled") throw new MedusaError(MedusaError.Types.INVALID_DATA, "Refund credit cannot be recorded on a canceled order")
  const changes = await service.listOrderChanges({ order_id: input.order_id,
    status: [OrderChangeStatus.PENDING, OrderChangeStatus.REQUESTED] }, { relations: ["actions"], take: null })
  let change = changes.find((row) => row.metadata?.refund_id === input.refund_id)
  if (!change) {
    change = await service.createOrderChange({ order_id: input.order_id, change_type: OrderChangeType.CREDIT_LINE,
      metadata: { refund_id: input.refund_id } })
  }
  const actions = change.actions ?? []
  if (!actions.length) {
    await service.addOrderAction({ order_change_id: change.id, order_id: input.order_id, version: change.version,
      action: ChangeActionType.CREDIT_LINE_ADD, reference: "refund", reference_id: input.refund_id, amount: input.credit_amount })
  } else if (actions.length !== 1 || actions[0].action !== ChangeActionType.CREDIT_LINE_ADD
    || actions[0].reference !== "refund" || actions[0].reference_id !== input.refund_id
    || !MathBN.eq(MathBN.convert(((actions[0] as typeof actions[number] & { amount?: unknown }).amount ?? 0) as never), input.credit_amount)) {
    throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "Refund credit needs staff review")
  }
  await service.confirmOrderChange(change.id)
  return new StepResponse()
})

// Refunds and their bookkeeping are irreversible and independently repairable.
const executeAllocatedRefundPaymentWorkflow = createWorkflow("execute-allocated-refund-payment", (input: RefundOperationInput) => {
  const result = refundPaymentOnce(input)
  const transaction = transform({ result }, ({ result }) => [{ order_id: result.order_id,
    amount: typeof result.amount === "number" ? -result.amount : MathBN.mult(result.amount, -1).toFixed(), currency_code: result.currency_code, reference: "refund", reference_id: result.refund_id }])
  addOrderTransactionStep(transaction).config({ noCompensation: true })
  repairRefundCredit(result)
  // Subscribers deduplicate by native refund id. Replays also repair a missed publication.
  emitEventStep({ eventName: PaymentEvents.REFUNDED, data: { id: result.payment_id } })
  return new WorkflowResponse(result)
})


// Native execute renews the lease and releases only its own lock, including when a provider is slow.
const refundUnderOrderLock = createStep("refund-under-order-lock", async (input: RefundOperationInput, { container }) => {
  const result = await withOrderPaymentLocks(container, input.order_id, async () => {
    const { result } = await executeAllocatedRefundPaymentWorkflow(container).run({ input })
    return result
  })
  return new StepResponse(result)
})

export const allocatedRefundPaymentWorkflow = createWorkflow("allocated-refund-payment", (input: RefundOperationInput) =>
  new WorkflowResponse(refundUnderOrderLock(input))
)


// Staff escape hatch for an intent that never reached acknowledgement, under the same order lock as every refund.
// No native row carries the key (provider failed or never ran): the intent is deleted. A native row carries the key but
// the intent has no refund_id (money moved, acknowledgement lost): the row is ADOPTED, so the same-key replay finishes
// the bookkeeping (transaction, credit line, event) without a second provider call. The reason is written first.
type ClearInput = { order_id: string; payment_id: string; cleared_by: string; note: string }
const clearUnconfirmedRefundStep = createStep("clear-unconfirmed-refund", async (input: ClearInput, { container }) => {
  const locking = container.resolve<ILockingModule>(Modules.LOCKING)
  const staff = container.resolve<StaffModuleService>(STAFF_MODULE)
  const result = await locking.execute(input.order_id, async () => {
    const service = container.resolve<IPaymentModuleService>(Modules.PAYMENT)
    const payment = await service.retrievePayment(input.payment_id, { relations: ["refunds"] }) as StoredPayment
    const operations = liveOperations(payment)
    const unconfirmed = Object.keys(operations).filter((key) => {
      const row = nativeRowOf(payment, key)
      return !operations[key].refund_id || !row || row.id !== operations[key].refund_id
    })
    if (!unconfirmed.length) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This payment has no unconfirmed refund to clear.")
    }
    const adopt = unconfirmed.filter((key) => !operations[key].refund_id && nativeRowOf(payment, key))
    const clear = unconfirmed.filter((key) => !nativeRowOf(payment, key))
    if (adopt.length + clear.length !== unconfirmed.length) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED,
        "A refund with this request key is recorded under another refund id, so it cannot be changed here. Check the payment's refunds instead.")
    }
    // The reason is staff-only: a private note on the order, never metadata. It is saved before any change, so a
    // failure here changes nothing and a retry only repeats a harmless note.
    const what = [adopt.length && `adopted ${adopt.length} recorded refund(s) to finish their bookkeeping`,
      clear.length && `cleared ${clear.length} unconfirmed refund(s)`].filter(Boolean).join(" and ")
    try {
      await staff.createStaffNotes({ target_type: "order", target_id: input.order_id, author_id: input.cleared_by, kind: "system",
        body: `Refund check: on payment ${input.payment_id} staff ${what} after checking the gateway. Reason: ${input.note}` })
    } catch {
      throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "The reason could not be saved as an order note, so nothing was changed. Try again.")
    }
    const at = new Date().toISOString()
    const operationWrites = {
      ...Object.fromEntries(clear.map((key) => [key, { cleared: true }])),
      ...Object.fromEntries(adopt.map((key) => [key, { ...operations[key], refund_id: nativeRowOf(payment, key)!.id }])),
    }
    // Who and when live in the audit entry and the order note, never in payment metadata (customer-readable surface).
    // A variable, like the intent writes, since the DTO type omits metadata.
    const update = { id: payment.id, metadata: { ...payment.metadata, staff_refund_operations: operationWrites } }
    try {
      await service.updatePayment(update)
    } catch (error) {
      // The note above already says the change was made: say plainly that it did not complete, then rethrow.
      try {
        await staff.createStaffNotes({ target_type: "order", target_id: input.order_id, author_id: input.cleared_by, kind: "system",
          body: `Refund check: the previous refund change on payment ${input.payment_id} did not complete. Nothing was changed; check the payment and try again.` })
      } catch { /* the original failure is the one to surface */ }
      throw error
    }
    return { payment_id: payment.id, cleared: clear.length, adopted: adopt.length, at }
  }, { timeout: 10, expire: 120 })
  return new StepResponse(result)
})

export const clearUnconfirmedRefundWorkflow = createWorkflow("clear-unconfirmed-refund", (input: ClearInput) =>
  new WorkflowResponse(clearUnconfirmedRefundStep(input))
)

type RecordAllocationInput = { order_id: string; payment_id: string; refund_id: string; allocation: RefundAllocation }
const recordRewardsRefundAllocation = createStep("record-rewards-refund-allocation", async (input: RecordAllocationInput, { container }) => {
  const result = await recordRefundAllocation(container, input.order_id, input.payment_id, input.refund_id, input.allocation)
  const order = await loadRewardsOrder(container, input.order_id)
  let complete = !!order
  if (order) {
    try { orderMoney(order) } catch { complete = false }
  }
  if (complete) await reconcileOrderRewards(container, input.order_id)
  return new StepResponse({ ...result, complete })
})

export const recordRefundAllocationWorkflow = createWorkflow("record-refund-allocation", (input: RecordAllocationInput) => {
  acquireLockStep({ key: input.order_id, timeout: 10, ttl: 120 })
  const result = recordRewardsRefundAllocation(input)
  releaseLockStep({ key: input.order_id })
  return new WorkflowResponse(result)
})
