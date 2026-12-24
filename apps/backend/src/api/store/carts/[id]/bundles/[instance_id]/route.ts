import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { removeBundleFromCart } from "../../../../../../lib/deals/bundle-service"

// DELETE /store/carts/:id/bundles/:instance_id: removes the whole bundle (never part of one).
export async function DELETE(req: MedusaRequest, res: MedusaResponse) {
  const removed = await removeBundleFromCart(req.scope, req.params.id, req.params.instance_id)
  res.json({ instance_id: req.params.instance_id, removed_lines: removed })
}
