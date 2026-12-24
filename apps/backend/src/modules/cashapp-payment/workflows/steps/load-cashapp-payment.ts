import { MedusaError } from "@medusajs/framework/utils"
import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"
import { loadCashAppByOrder, loadCashAppByPayment, LoadedCashApp } from "../../lib/load"

export type LoadCashAppPaymentInput = { payment_id?: string; order_id?: string }

export const loadCashAppPaymentStep = createStep(
  "load-cash-app-payment",
  async (input: LoadCashAppPaymentInput, { container }) => {
    let loaded: LoadedCashApp | null = null
    if (input.payment_id) {
      loaded = await loadCashAppByPayment(container, input.payment_id)
    } else if (input.order_id) {
      loaded = await loadCashAppByOrder(container, input.order_id)
    }
    if (!loaded) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "No Cash App payment found for this order")
    }
    return new StepResponse(loaded)
  }
)
