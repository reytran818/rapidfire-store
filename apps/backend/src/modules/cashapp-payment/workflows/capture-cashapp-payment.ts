import {
  WorkflowResponse,
  createWorkflow,
  transform,
  when,
} from "@medusajs/framework/workflows-sdk"
import type { CreateOrderTransactionDTO, PaymentDTO } from "@medusajs/framework/types"
import { addOrderTransactionStep, capturePaymentStep, capturePaymentWorkflow, useQueryGraphStep } from "@medusajs/medusa/core-flows"
import { normalizeTxnId } from "../lib/decisions"
import { loadCashAppPaymentStep } from "./steps/load-cashapp-payment"
import { recordCashAppAuditStep } from "./steps/record-cashapp-audit"
import { publishCashAppCapturesStep } from "./steps/publish-cashapp-captures"
import { reserveCashAppTxnStep } from "./steps/reserve-cashapp-txn"
import { validateCashAppCaptureStep } from "./steps/validate-capture"

export const captureCashAppPaymentWorkflowId = "capture-cashapp-payment"

export type CaptureCashAppPaymentInput = {
  payment_id: string
  /** What staff saw arrive in Cash App; must equal the payment amount to the cent. */
  amount_received: string
  cashapp_txn_id?: string | null
  note?: string | null
  /** Admin user id (from the authenticated request). */
  actor_id: string
}

/**
 * "Mark paid": staff confirmed the money in the store's Cash App account.
 * Runs Medusa's own capturePaymentWorkflow (payment.captured event, order
 * transaction, payment status "Captured") and records who did it. A payment
 * that is already captured repairs its reservation, audit and order transactions. Open orders
 * also repair collection totals and capture publication. Canceled orders repair bookkeeping only.
 * The admin route holds a lock per payment so two clicks cannot race.
 *
 * The Cash App txn id is normalized (trimmed, leading "#" removed, upper case)
 * and reserved on the payment's ledger row (created if missing) BEFORE the
 * capture: a txn id already used by another payment fails on the unique index
 * there, so nothing is captured. Compensation retains the reservation whenever any native capture exists.
 */
export const captureCashAppPaymentWorkflow = createWorkflow(
  captureCashAppPaymentWorkflowId,
  (input: CaptureCashAppPaymentInput) => {
    const loaded = loadCashAppPaymentStep({ payment_id: input.payment_id })

    const txnId = transform({ input }, (data) => normalizeTxnId(data.input.cashapp_txn_id))
    const validateInput = transform({ loaded, input, txnId }, (data) => ({
      loaded: data.loaded,
      amount_received: data.input.amount_received,
      cashapp_txn_id: data.txnId,
    }))
    const validation = validateCashAppCaptureStep(validateInput)

    const reserveInput = transform({ loaded, txnId }, (data) => ({
      loaded: data.loaded,
      cashapp_txn_id: data.txnId,
    }))
    const record = reserveCashAppTxnStep(reserveInput)

    when("cashapp-capture-needed", { validation }, (data) => data.validation.capture).then(() => {
      const captureInput = transform({ input }, (data) => ({
        payment_id: data.input.payment_id,
        captured_by: data.input.actor_id,
      }))
      capturePaymentWorkflow.runAsStep({ input: captureInput })
    })

    // Canceled captured orders repair bookkeeping only, preserving canceled collection totals/status.
    // Native capture may commit before collection totals are updated. Its already-captured
    // path recalculates the collection without creating a capture or calling the provider.
    // Use only the step here: publication remains gated by the audit below.
    when("cashapp-capture-collection-repair", { validation }, (data) => data.validation.already_captured && !data.validation.bookkeeping_only).then(() => {
      capturePaymentStep({ payment_id: input.payment_id })
    })

    // Core compensation removes order transactions while retaining the irreversible capture.
    // Repair that bookkeeping on a captured retry without another capture.
    when("cashapp-capture-transactions-repair", { validation, loaded }, (data) =>
      data.validation.already_captured && !!data.loaded.order
    ).then(() => {
      const captured = useQueryGraphStep({
        entity: "payment",
        fields: ["id", "currency_code", "captures.id", "captures.amount", "captures.raw_amount"],
        filters: { id: input.payment_id },
        options: { throwIfKeyNotFound: true },
      }).config({ name: "cashapp-captured-payment-query" })
      const transactions = transform({ loaded, captured }, (data): CreateOrderTransactionDTO[] => {
        // The query validates the payment; the enclosing condition validates the order.
        const payment = data.captured.data[0] as unknown as PaymentDTO
        return (payment.captures ?? []).map((capture) => ({
          order_id: data.loaded.order!.id,
          amount: capture.raw_amount ?? capture.amount,
          currency_code: payment.currency_code,
          reference: "capture",
          reference_id: capture.id,
        }))
      })
      addOrderTransactionStep(transactions)
    })

    // A native capture is irreversible here. Retrying after a later audit failure must repair that audit.
    const auditInput = transform({ loaded, input, record }, (data) => ({
      loaded: { ...data.loaded, record: data.record },
      action: "marked_paid" as const,
      actor_type: "staff" as const,
      actor_id: data.input.actor_id,
      cashapp_txn_id: data.record.cashapp_txn_id,
      note: data.input.note ?? null,
    }))
    const audit = recordCashAppAuditStep(auditInput)
    when("cashapp-capture-publication-allowed", { validation }, (data) => !data.validation.bookkeeping_only).then(() => {
      publishCashAppCapturesStep({ loaded, audit })
    })

    const result = transform({ validation, loaded }, (data) => ({
      payment_id: data.loaded.payment.id,
      order_id: data.loaded.order?.id ?? null,
      already_captured: data.validation.already_captured,
    }))
    return new WorkflowResponse(result)
  }
)
