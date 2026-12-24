import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { listMovements, MovementsQuerySchema } from "../../../../lib/inventory/movements-query"
import { dbOf } from "../../../../lib/inventory/settle"
import { parseOrThrow } from "../helpers"

// GET /admin/inventory-ops/movements?inventory_item_id=&product_id=&reason=a,b&order_id=&import_id=&actor_id=
//     &q=&from=&to=&hide_baseline=true&offset=&limit=
// The stock movement ledger, newest first. Admin auth only.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const query = parseOrThrow(MovementsQuerySchema, req.query)
  res.json(await listMovements(dbOf(req.scope), query))
}
