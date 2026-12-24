import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { applyStockImportWorkflow } from "../../../../../workflows/inventory-ops/stock-import"
import { actorId, parseOrThrow } from "../../helpers"
import { RestockApplySchema } from "../../validators"

// POST /admin/inventory-ops/restock/apply  { import_id, rows: [row numbers to apply] }
// Re-validates the stored upload against live stock and writes only rows that
// are still error-free, through Medusa's inventory workflow. Once per import.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(RestockApplySchema, req.body)
  const { result } = await applyStockImportWorkflow(req.scope).run({
    input: { import_id: body.import_id, rows: [...new Set(body.rows)], actor_id: actorId(req) },
  })
  res.json(result)
}
