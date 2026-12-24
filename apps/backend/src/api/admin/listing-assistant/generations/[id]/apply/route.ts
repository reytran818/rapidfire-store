import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  listingApplyToProductWorkflow,
  prepareApply,
  type ApplyToProductRequest,
} from "../../../../../../workflows/listing/apply-to-product"
import { loadGeneration } from "../../../../../../workflows/listing/shared"
import { actorId, ApplySchema, parseOrThrow, withReviewErrors } from "../../../validators"

// POST /admin/listing-assistant/generations/:id/apply
// Saves the ticked parts of a reviewed draft to an existing product (the
// product-page widget, or "update the existing listing instead").
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(ApplySchema, req.body)
  const input: ApplyToProductRequest = { ...body, generation_id: req.params.id, actor_id: actorId(req) }
  await withReviewErrors(res, async () => {
    const row = await loadGeneration(req.scope, req.params.id)
    await prepareApply(req.scope, input, row)
    const { result } = await listingApplyToProductWorkflow(req.scope).run({ input })
    res.json(result)
  })
}
