import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { listingDiscardGenerationWorkflow } from "../../../../../../workflows/listing/generation-status"

// POST /admin/listing-assistant/generations/:id/discard (bulk review queue).
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { result } = await listingDiscardGenerationWorkflow(req.scope).run({ input: { generation_id: req.params.id } })
  res.json(result)
}
