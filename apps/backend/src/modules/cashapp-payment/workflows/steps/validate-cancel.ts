import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"
import { decideCancel, orderPaymentCancelBlock } from "../../lib/decisions"
import type { LoadedCashApp } from "../../lib/load"
import { isCashAppProviderId } from "../../lib/session"

const REFUSALS: Record<string, string> = {
  captured: "This payment is already captured. Refund it from the order page instead of canceling it as unpaid.",
  has_capture:
    "This order has a capture recorded, so it cannot be canceled as unpaid. Check all payments and refund or edit the order by hand.",
  has_authorization:
    "This order has another authorized payment, so it cannot be canceled as unpaid. Check all payments and review the order by hand.",
  not_cashapp: "This is not a Cash App payment.",
  has_fulfillment: "This order has a fulfillment. Cancel the fulfillment first.",
}

export const validateCashAppCancelStep = createStep(
  "validate-cash-app-cancel",
  async (input: { loaded: LoadedCashApp }, { container }) => {
    const { payment, order } = input.loaded
    if (!order) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This payment has no order to cancel.")
    }
    const block = orderPaymentCancelBlock(payment.id, order.payments)
    const decision = block && order.status !== "canceled" ? { action: "refuse" as const, reason: block } : decideCancel({
      payment,
      isCashApp: isCashAppProviderId(payment.provider_id),
      orderStatus: order.status,
      activeFulfillments: order.active_fulfillments,
    })
    if (decision.action === "refuse") {
      if (decision.reason === "has_capture" || decision.reason === "has_authorization") {
        container
          .resolve(ContainerRegistrationKeys.LOGGER)
          .warn(
            `[cashapp] UNPAID CASH APP ORDER NEEDS STAFF ACTION: order ${order.id} (payment ${payment.id}) ${decision.reason === "has_capture" ? "has a capture row" : "has another authorized payment"}; refused to cancel it as unpaid`
          )
      }
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, REFUSALS[decision.reason])
    }
    return new StepResponse({
      cancel: decision.action === "cancel",
      already_canceled: decision.action === "noop",
    })
  }
)
