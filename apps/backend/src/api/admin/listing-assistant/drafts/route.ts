import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { listingCreateManualDraftWorkflow, prepareManualDraft } from "../../../../workflows/listing/create-draft-product"
import { actorId, ManualDraftSchema, parseOrThrow, withReviewErrors } from "../validators"

// POST /admin/listing-assistant/drafts   (listing.use)
// A draft product typed by hand, for when there is no photo reading (no AI key): the same shape as a photo draft
// (Size option, variant denominations, inventory plan, strain profile), UNPUBLISHED, no prices, every stock level 0.
// Compliance and duplicate problems come back with their details and nothing is created.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const input = { ...parseOrThrow(ManualDraftSchema, req.body), actor_id: actorId(req) }
  await withReviewErrors(res, async () => {
    // Dry run first so review problems keep their details (a workflow error loses them); the workflow validates again.
    await prepareManualDraft(req.scope, input)
    const { result } = await listingCreateManualDraftWorkflow(req.scope).run({ input })
    res.json({ product_id: result.product_id, status: "draft", inventory: result.inventory })
  })
}
