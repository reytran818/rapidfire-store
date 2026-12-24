import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { removeDeliveryRule } from "../../../../../lib/costing/mutations"
import { dbOf } from "../../../../../lib/inventory/settle"

// DELETE /admin/costs/delivery-rules/:id. Orders already snapshotted keep the cost they were given.
export async function DELETE(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  await removeDeliveryRule(dbOf(req.scope), req.params.id)
  res.json({ id: req.params.id, deleted: true })
}
