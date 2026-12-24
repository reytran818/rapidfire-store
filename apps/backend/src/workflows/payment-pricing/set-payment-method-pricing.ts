import { acquireLockStep, releaseLockStep } from "@medusajs/medusa/core-flows"
import { createStep, createWorkflow, StepResponse, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import { settleCart } from "../../lib/cart-settle"
import type { PaymentAdjustment } from "../../lib/pricing-rules/payment-method"
import { syncPaymentMethodPricing } from "../../lib/pricing-rules/payment-pricing-step"

// Writes the payment-method credit line for the chosen provider, then the rest of the cart-settle list, UNDER THE CART LOCK:
// the same lock key Medusa's cart workflows take (acquireLockStep on the cart id). The refresh hook (cart-settle.ts) writes
// the same line while it runs inside refreshCartItemsWorkflow, which holds that lock, so the two can no longer interleave
// into two lines. The write itself re-reads the cart and replaces every payment-method line, so it also repairs a duplicate.

export type SetPaymentMethodPricingInput = { cart_id: string; provider_id: string | null }

const writePricingLines = createStep(
  "write-pricing-lines",
  async (input: SetPaymentMethodPricingInput, { container }) => {
    const { adjustment } = await syncPaymentMethodPricing(container, input.cart_id, input.provider_id)
    await settleCart(container, input.cart_id)
    return new StepResponse({ adjustment })
  }
)

export const setPaymentMethodPricingWorkflow = createWorkflow("set-payment-method-pricing", (input: SetPaymentMethodPricingInput) => {
  acquireLockStep({ key: input.cart_id, timeout: 10, ttl: 30 })
  const result = writePricingLines(input)
  releaseLockStep({ key: input.cart_id })
  return new WorkflowResponse(result as unknown as { adjustment: PaymentAdjustment | null })
})
