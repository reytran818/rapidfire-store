import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { parseOrThrow } from "../../../../lib/affiliate/http"
import { screenTestimonial } from "../../../../lib/reviews/compliance"

const Body = z.object({ quote: z.string().max(2000), author_name: z.string().max(100).optional() }).strict()

// POST /admin/testimonials/screen { quote, author_name? }
// The STRICT compliance screen (price, deal, free, giveaway and delivery claims block) for the testimonial form, so staff
// see the findings before they try to publish. Nothing is stored.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(Body, req.body)
  res.json({ screening: screenTestimonial(body) })
}
