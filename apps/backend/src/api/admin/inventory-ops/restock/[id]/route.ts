import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { ledgerService } from "../../../../../lib/inventory/module"
import { serializeImport } from "../serialize"

// GET /admin/inventory-ops/restock/:id
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const record = await ledgerService(req.scope).retrieveStockImport(req.params.id).catch(() => null)
  if (!record) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Import not found.")
  res.json({ import: serializeImport(record, true) })
}
