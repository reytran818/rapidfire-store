import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { evaluateEligibility } from "../../../../lib/reviews/eligibility"
import { reviewerDisplayName } from "../../../../lib/reviews/display-name"
import { loadCustomerName, loadCustomerOrders, reviewService } from "../../../../lib/reviews/service"

// GET /store/reviews/eligibility?product_id=  (signed-in customer)
// Whether this customer may review the product: { eligible, reason }. The review form shows only when eligible.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const customerId = req.auth_context?.actor_id
  if (!customerId) {
    throw new MedusaError(MedusaError.Types.UNAUTHORIZED, "Sign in to write a review.")
  }
  const productId = typeof req.query.product_id === "string" ? req.query.product_id.trim() : ""
  if (!productId || productId.length > 100) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "product_id is required")
  }
  const existing = await reviewService(req.scope).listReviews(
    { product_id: productId, customer_id: customerId },
    { select: ["id", "status"], take: 1 }
  )
  const orders = await loadCustomerOrders(req.scope, customerId)
  const result = evaluateEligibility({ productId, orders, alreadyReviewed: existing.length > 0 })
  // The name this customer would be shown as (their own data, returned to them) so the form can say it plainly.
  const name = result.eligible ? await loadCustomerName(req.scope, customerId) : null
  res.setHeader("Cache-Control", "private, no-store")
  res.json({
    eligible: result.eligible,
    reason: result.reason,
    // Lets the page say "Your review is waiting to be read" without exposing the text of other statuses.
    existing_status: existing[0]?.status ?? null,
    display_name: name ? reviewerDisplayName(name.first, name.last) : null,
  })
}
