import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { reviewService } from "../../../lib/reviews/service"

// GET /store/testimonials
// Quotes staff chose to show on the home page: published AND consent confirmed, in staff order. Quote and author
// name only.
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const rows = await reviewService(req.scope).listTestimonials(
    { published: true, consent_confirmed: true },
    { take: 12, order: { sort_order: "ASC", created_at: "DESC" } }
  )
  res.setHeader("Cache-Control", "public, max-age=30")
  res.json({ testimonials: rows.map((t) => ({ id: t.id, quote: t.quote, author_name: t.author_name })) })
}
