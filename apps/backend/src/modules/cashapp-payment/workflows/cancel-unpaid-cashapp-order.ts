import {
  WorkflowResponse,
  createWorkflow,
  transform,
  when,
} from "@medusajs/framework/workflows-sdk"
import { cancelOrderWorkflow } from "@medusajs/medusa/core-flows"
import { loadCashAppPaymentStep } from "./steps/load-cashapp-payment"
import { recordCashAppAuditStep } from "./steps/record-cashapp-audit"
import { validateCashAppCancelStep } from "./steps/validate-cancel"

export const cancelUnpaidCashAppOrderWorkflowId = "cancel-unpaid-cashapp-order"

export type CancelUnpaidCashAppOrderInput = {
  payment_id: string
  /** Admin user id, or undefined for the auto-cancel job. */
  actor_id?: string | null
  auto?: boolean
  reason?: string | null
}

/**
 * "Cancel unpaid" and the auto-cancel job: cancels the order through Medusa's
 * cancelOrderWorkflow, which cancels the uncaptured payment and deletes the
 * stock reservations (stock is released). Refused once the payment is captured
 * (that needs a refund instead) or while a fulfillment exists.
 */
export const cancelUnpaidCashAppOrderWorkflow = createWorkflow(
  cancelUnpaidCashAppOrderWorkflowId,
  (input: CancelUnpaidCashAppOrderInput) => {
    const loaded = loadCashAppPaymentStep({ payment_id: input.payment_id })
    const validation = validateCashAppCancelStep({ loaded })

    when("cashapp-cancel-needed", { validation }, (data) => data.validation.cancel).then(() => {
      const cancelInput = transform({ loaded, input }, (data) => ({
        order_id: data.loaded.order?.id as string,
        canceled_by: data.input.actor_id ?? undefined,
      }))
      cancelOrderWorkflow.runAsStep({ input: cancelInput })

      const auditInput = transform({ loaded, input }, (data) => ({
        loaded: data.loaded,
        action: data.input.auto ? ("auto_canceled" as const) : ("canceled_unpaid" as const),
        actor_type: data.input.auto ? ("system" as const) : ("staff" as const),
        actor_id: data.input.actor_id ?? null,
        reason: data.input.reason ?? null,
      }))
      recordCashAppAuditStep(auditInput)
    })

    const result = transform({ validation, loaded }, (data) => ({
      payment_id: data.loaded.payment.id,
      order_id: data.loaded.order?.id ?? null,
      already_canceled: data.validation.already_canceled,
    }))
    return new WorkflowResponse(result)
  }
)
