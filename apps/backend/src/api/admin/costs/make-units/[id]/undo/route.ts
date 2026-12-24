import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { undoMakeUnits } from "../../../../../../lib/costing/make-units"
import { actorId } from "../../../../inventory-ops/helpers"

// POST /admin/costs/make-units/:id/undo -> puts the bulk grams back and removes the made units, while that is still safe.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.json(await undoMakeUnits(req.scope, req.params.id, actorId(req)))
}
