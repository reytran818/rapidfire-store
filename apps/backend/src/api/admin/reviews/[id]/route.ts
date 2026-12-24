import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { parseOrThrow } from "../../../../lib/affiliate/http"
import { applyAdminChange, withReviewLock } from "../../../../lib/reviews/admin-flow"
import { reviewService } from "../../../../lib/reviews/service"
import { AdminReviewActionSchema } from "../../../../lib/reviews/validators"

// POST /admin/reviews/:id   { action?: approve|reject|unpublish, title?, body?, staff_note?, acknowledge_flags? }
// Edit the text (not while published), then decide. The compliance screening is re-run on the text as saved: a
// review with a BLOCK finding cannot be approved; one with only FLAG findings needs acknowledge_flags=true.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const change = parseOrThrow(AdminReviewActionSchema, req.body)
  return withReviewLock(req.scope, req.params.id, async () => {
    const service = reviewService(req.scope)
    const [row] = await service.listReviews({ id: req.params.id }, { take: 1 })
    if (!row) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Review not found")

    const result = applyAdminChange(row as never, change, req.auth_context?.actor_id ?? null)
    if (!result.ok) {
      res.status(result.code === "invalid" ? 400 : 409).json({ type: result.code, message: result.message, screening: result.screening })
      return
    }
    const updated = await service.updateReviews({ id: row.id, ...result.patch } as never)
    // A staff decision starts the review's report count afresh: old reports must not pull it again after a re-approval.
    if (change.action === "approve" || change.action === "reject") {
      const old = await service.listReviewReports({ review_id: row.id }, { select: ["id"], take: 1000 })
      if (old.length) await service.deleteReviewReports(old.map((r) => r.id))
      await service.updateReviews({ id: row.id, report_count: 0 } as never)
    }
    res.json({ review: { id: updated.id, status: updated.status, screening: updated.screening } })
  })
}
