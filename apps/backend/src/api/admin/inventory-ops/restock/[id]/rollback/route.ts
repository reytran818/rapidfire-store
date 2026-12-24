import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { rollbackStockImportWorkflow } from "../../../../../../workflows/inventory-ops/stock-import"
import { actorId } from "../../../helpers"

// POST /admin/inventory-ops/restock/:id/rollback
// Reverses the import's own change per item and leaves alone any item whose
// stock was changed by a person or another import since (reported as a conflict).
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { result } = await rollbackStockImportWorkflow(req.scope).run({
    input: { import_id: req.params.id, actor_id: actorId(req) },
  })
  res.json(result)
}
