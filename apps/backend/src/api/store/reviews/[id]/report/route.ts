import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { withReviewLock } from "../../../../../lib/reviews/admin-flow"
import { isUniqueViolation } from "../../../../../lib/affiliate/errors"
import { parseOrThrow } from "../../../../../lib/affiliate/http"
import { clientIpOf, ipDigest } from "../../../../../lib/client-ip"
import { isPaidOrder, orderHasProduct } from "../../../../../lib/reviews/eligibility"
import { rateAddress } from "../../../../../lib/reviews/ip"
import { submitReviewReport } from "../../../../../lib/reviews/report-flow"
import type { ReportService } from "../../../../../lib/reviews/report-flow"
import { loadCustomerOrders, reporterKey, reviewService } from "../../../../../lib/reviews/service"
import { ReportReviewSchema } from "../../../../../lib/reviews/validators"

// POST /store/reviews/:id/report  (anyone with the publishable key; signed-in customers are counted by account)
// "Report this review". One report per reader per review (signed-out readers by IPv4 or IPv6 /64). Every report shows
// in the staff queue; only DISTINCT readers who are signed in with a paid order for this product, reporting after the
// last staff decision, count toward REPORTS_TO_UNPUBLISH (then an approved review returns to the queue).
// The reader's order lookup runs before any lock; only the write section takes the data-requests write lock and
// `review:<id>` (lib/reviews/report-flow.ts).
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(ReportReviewSchema, req.body)
  const id = req.params.id
  const customerId = req.auth_context?.actor_id ?? null
  const ip = clientIpOf(req as never)
  await submitReviewReport(
    {
      service: reviewService(req.scope) as unknown as ReportService,
      locked: (run) => withReviewLock(req.scope, id, run),
      isUniqueViolation,
      reporterKeyFor: async (review) => {
        if (customerId) {
          // A signed-in reader weighs more only with a paid order that contains this product.
          const orders = await loadCustomerOrders(req.scope, customerId)
          const verified = orders.some((o) => isPaidOrder(o) && orderHasProduct(o, review.product_id))
          return reporterKey(verified ? "verified" : "customer", customerId)
        }
        return ip ? reporterKey("ip", ipDigest(rateAddress(ip))) : reporterKey("anon", null)
      },
    },
    id,
    body.reason ?? "other"
  )
  res.json({ ok: true })
}
