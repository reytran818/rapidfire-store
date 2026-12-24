import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { settleStaleListingRows } from "../../../../../workflows/listing/generate-listing"
import { reviewForRow } from "../../../../../workflows/listing/review"
import { loadGeneration } from "../../../../../workflows/listing/shared"
import { serializeGeneration, serializeReview, userEmails } from "../../serialize"
import { parseOrThrow, ReviewQuerySchema } from "../../validators"

// GET /admin/listing-assistant/generations/:id?product_id=
// The logged generation and a fresh review (current catalog, duplicates and,
// with product_id, that product's current copy). The admin polls this while
// the generation is "running". Read-only, except that a generation stuck past
// the stale window is closed as failed.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const query = parseOrThrow(ReviewQuerySchema, req.query)
  let row = await loadGeneration(req.scope, req.params.id)
  if ((await settleStaleListingRows(req.scope, [row])).length) {
    row = await loadGeneration(req.scope, req.params.id)
  }
  const emails = await userEmails(req.scope, [row.created_by, row.applied_by])
  const review = await reviewForRow(req.scope, row, query.product_id ?? row.product_id)
  res.json({ generation: serializeGeneration(row, emails), review: review ? serializeReview(review) : null })
}
