import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"
import { cashAppCheckoutDeps, hasOtherOpenUnpaidCashApp } from "../../lib/abuse"
import type { LoadedCashApp } from "../../lib/load"

/**
 * "I've paid" adds CASHAPP_REPORTED_GRACE_HOURS to the auto-cancel deadline
 * only when the buyer (by order email) has no OTHER open unpaid Cash App
 * order. Otherwise the report is still recorded for staff, without extension.
 */
export const checkCashAppReportGraceStep = createStep(
  "check-cash-app-report-grace",
  async (input: { loaded: LoadedCashApp }, { container }) => {
    const { order, record, payment } = input.loaded
    const others = await hasOtherOpenUnpaidCashApp(cashAppCheckoutDeps(container), order?.email, {
      recordId: record?.id ?? null,
      sessionId: payment.payment_session_id,
    })
    return new StepResponse({ grace_allowed: !others })
  }
)
