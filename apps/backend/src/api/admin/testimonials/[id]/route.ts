import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { parseOrThrow } from "../../../../lib/affiliate/http"
import { checkTestimonialPublishable } from "../../../../lib/reviews/admin-flow"
import { reviewService } from "../../../../lib/reviews/service"
import { TestimonialPatchSchema } from "../../../../lib/reviews/validators"

// POST /admin/testimonials/:id: edit, publish or unpublish. DELETE: remove.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const patch = parseOrThrow(TestimonialPatchSchema, req.body)
  const service = reviewService(req.scope)
  const [row] = await service.listTestimonials({ id: req.params.id }, { take: 1 })
  if (!row) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Testimonial not found")
  const next = {
    quote: patch.quote ?? row.quote,
    author_name: patch.author_name ?? row.author_name,
    consent_confirmed: patch.consent_confirmed ?? row.consent_confirmed,
    published: patch.published ?? row.published,
  }
  const check = checkTestimonialPublishable(next)
  if (!check.ok) throw new MedusaError(MedusaError.Types.INVALID_DATA, check.message)
  const t = await service.updateTestimonials({ id: row.id, ...next, ...(patch.sort_order !== undefined ? { sort_order: patch.sort_order } : {}) })
  res.json({ testimonial: t })
}

export async function DELETE(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  await reviewService(req.scope).deleteTestimonials(req.params.id)
  res.json({ id: req.params.id, deleted: true })
}
