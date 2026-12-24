import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import {
  listingCreateDraftProductWorkflow,
  prepareDraftProduct,
  type CreateDraftRequest,
} from "../../../../../../workflows/listing/create-draft-product"
import { loadGeneration } from "../../../../../../workflows/listing/shared"
import { actorId, CreateDraftSchema, parseOrThrow, withReviewErrors } from "../../../validators"

// POST /admin/listing-assistant/generations/:id/create
// "Create as draft": an UNPUBLISHED product with no prices and no stock.
// Compliance violations and possible duplicates come back as 400/409/422
// with their details; nothing is created then.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(CreateDraftSchema, req.body)
  const input: CreateDraftRequest = { ...body, generation_id: req.params.id, actor_id: actorId(req) }
  await withReviewErrors(res, async () => {
    // Dry run first so review problems return with their details (a workflow
    // error loses them); the workflow validates again before writing.
    await prepareDraftProduct(req.scope, input, await loadGeneration(req.scope, req.params.id))
    const { result } = await listingCreateDraftProductWorkflow(req.scope).run({ input })
    res.json({ product_id: result.product_id, status: "draft", inventory: result.inventory })
  })
}
