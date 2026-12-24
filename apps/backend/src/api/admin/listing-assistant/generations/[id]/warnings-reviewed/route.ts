import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { listingMarkWarningsReviewedWorkflow } from "../../../../../../workflows/listing/generation-status"
import { actorId } from "../../../validators"

// POST /admin/listing-assistant/generations/:id/warnings-reviewed
// Checklist item: staff confirm they reviewed the photo compliance warnings.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { result } = await listingMarkWarningsReviewedWorkflow(req.scope).run({
    input: { generation_id: req.params.id, actor_id: actorId(req) },
  })
  res.json(result)
}
