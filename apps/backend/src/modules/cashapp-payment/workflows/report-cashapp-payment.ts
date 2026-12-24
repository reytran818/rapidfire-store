import { WorkflowResponse, createWorkflow, transform } from "@medusajs/framework/workflows-sdk"
import { checkCashAppReportGraceStep } from "./steps/check-report-grace"
import { loadCashAppPaymentStep } from "./steps/load-cashapp-payment"
import { recordCashAppAuditStep } from "./steps/record-cashapp-audit"
import { validateCashAppReportStep } from "./steps/validate-report"

export const reportCashAppPaymentWorkflowId = "report-cashapp-payment"

export type ReportCashAppPaymentInput = {
  order_id: string
  /** Customer's Cash App display name or $cashtag, already normalized. */
  reported_name: string
}

/**
 * "I've paid": stores the customer's Cash App name so staff can match the
 * payment faster. It NEVER changes payment status: only staff capture. It
 * extends the auto-cancel deadline only when the buyer has no other open
 * unpaid Cash App order.
 */
export const reportCashAppPaymentWorkflow = createWorkflow(
  reportCashAppPaymentWorkflowId,
  (input: ReportCashAppPaymentInput) => {
    const loaded = loadCashAppPaymentStep({ order_id: input.order_id })
    validateCashAppReportStep({ loaded })
    const grace = checkCashAppReportGraceStep({ loaded })
    const auditInput = transform({ loaded, input, grace }, (data) => ({
      loaded: data.loaded,
      action: "customer_reported" as const,
      actor_type: "customer" as const,
      actor_id: null,
      reported_name: data.input.reported_name,
      grace_allowed: data.grace.grace_allowed,
    }))
    const recorded = recordCashAppAuditStep(auditInput)
    return new WorkflowResponse(recorded)
  }
)
