import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { applyPaymentMethodPricing } from "../../../../../lib/pricing-rules/payment-method-switch"
import { loadCartForPricing } from "../../../../../lib/pricing-rules/payment-pricing-step"
import { amountToCents } from "../../../../../lib/pricing-rules/money"
import { appliedPaymentAdjustments } from "../../../../../lib/pricing-rules/payment-method"
import type { PaymentPricingBody } from "./validators"

type Query = { graph(args: Record<string, unknown>): Promise<{ data: Array<Record<string, unknown>> }> }

// POST /store/carts/:id/payment-pricing { provider_id }
// Called by the checkout when the shopper picks a payment method, BEFORE the payment session is
// created: it sets the crypto discount / Cash App fee line for that provider from the cart's own
// totals and the "Deals & fees" settings (never from the client), drops sessions of other
// providers and refreshes the payment collection. The session created next (crypto quote, Cash App
// instructions) is for the final price. completeCartWorkflow re-checks it (runCheckoutGuards).
export async function POST(req: AuthenticatedMedusaRequest<PaymentPricingBody>, res: MedusaResponse) {
  const cartId = req.params.id
  const cart = await loadCartForPricing(req.scope, cartId)
  if (!cart) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Cart not found")
  }
  if (cart.completed_at) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This cart is already completed", "shopper_refusal")
  }
  const { adjustment } = await applyPaymentMethodPricing(req.scope, cartId, req.validatedBody.provider_id)

  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query
  const { data } = await query.graph({
    entity: "cart",
    fields: ["id", "total", "item_total", "shipping_total", "credit_lines.amount", "credit_lines.reference", "credit_lines.reference_id", "credit_lines.metadata"],
    filters: { id: cartId },
  })
  const fresh = (data[0] ?? {}) as Record<string, unknown> & { credit_lines?: Parameters<typeof appliedPaymentAdjustments>[0] }
  res.json({
    payment_pricing: {
      provider_id: req.validatedBody.provider_id,
      adjustment: adjustment
        ? { kind: adjustment.kind, label: adjustment.label, percent: adjustment.percent, amount_cents: adjustment.amount_cents }
        : null,
      applied: appliedPaymentAdjustments(fresh.credit_lines, amountToCents),
      total: Number(fresh.total ?? 0),
    },
  })
}
