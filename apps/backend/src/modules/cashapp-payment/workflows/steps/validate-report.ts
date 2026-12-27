import { MedusaError } from "@medusajs/framework/utils"
import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"
import { MAX_CUSTOMER_REPORTS } from "../../lib/decisions"
import type { LoadedCashApp } from "../../lib/load"

export const validateCashAppReportStep = createStep(
  "validate-cash-app-report",
  async (input: { loaded: LoadedCashApp }) => {
    const { payment, order, record } = input.loaded
    if (!record || !order) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "No Cash App payment found for this order")
    }
    if (payment.captured_at) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This payment is already confirmed.", "shopper_refusal")
    }
    if (payment.canceled_at || order.status === "canceled") {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This order was canceled.", "shopper_refusal")
    }
    if ((record.customer_report_count ?? 0) >= MAX_CUSTOMER_REPORTS) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "We already have your payment details. Contact us if something changed.",
        "shopper_refusal"
      )
    }
    return new StepResponse({ ok: true })
  }
)
