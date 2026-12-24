import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { setDeliveryOverride } from "../../../../../../lib/costing/mutations"
import { DeliveryOverrideBody } from "../../../../../../lib/costing/validators"
import { dbOf } from "../../../../../../lib/inventory/settle"
import { actorId, parseOrThrow } from "../../../../inventory-ops/helpers"

// PUT /admin/costs/orders/:order_id/delivery { cost: "8.50" | null }
// The actual courier fee, label cost or driver pay for ONE order, entered after the fact. It wins over any rule;
// null removes the override and the rules apply again.
export async function PUT(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(DeliveryOverrideBody, req.body)
  const delivery = await setDeliveryOverride(dbOf(req.scope), req.params.order_id, body.cost, actorId(req))
  res.json({ order_id: req.params.order_id, delivery })
}
