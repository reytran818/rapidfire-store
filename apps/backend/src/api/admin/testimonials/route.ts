import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { parseOrThrow } from "../../../lib/affiliate/http"
import { checkTestimonialPublishable } from "../../../lib/reviews/admin-flow"
import { screenTestimonial } from "../../../lib/reviews/compliance"
import { reviewService } from "../../../lib/reviews/service"
import { TestimonialSchema } from "../../../lib/reviews/validators"

// GET /admin/testimonials: every testimonial in display order.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const rows = await reviewService(req.scope).listTestimonials({}, { take: 200, order: { sort_order: "ASC", created_at: "DESC" } })
  res.json({ testimonials: rows.map((t) => ({ ...t, screening: screenTestimonial({ quote: t.quote }) })) })
}

// POST /admin/testimonials: create one (a quote staff typed, or one copied from an approved review).
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(TestimonialSchema, req.body)
  const draft = {
    quote: body.quote,
    author_name: body.author_name,
    consent_confirmed: body.consent_confirmed === true,
    published: body.published === true,
  }
  const check = checkTestimonialPublishable(draft)
  if (!check.ok) throw new MedusaError(MedusaError.Types.INVALID_DATA, check.message)
  const t = await reviewService(req.scope).createTestimonials({
    ...draft,
    source_review_id: body.source_review_id ?? null,
    sort_order: body.sort_order ?? 0,
  })
  res.status(201).json({ testimonial: t })
}
