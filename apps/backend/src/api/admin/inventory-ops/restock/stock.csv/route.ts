import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { loadCatalogIndex } from "../../../../../lib/inventory/restock/catalog-index"
import { requireWarehouse } from "../../../../../lib/inventory/restock/service"
import { buildStockTemplate } from "../../../../../lib/inventory/restock/template"
import { dbOf } from "../../../../../lib/inventory/settle"

// GET /admin/inventory-ops/restock/stock.csv
// Current stock at the warehouse as a restock template (fill in "quantity", upload it back).
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const locationId = await requireWarehouse(req.scope)
  const csv = buildStockTemplate(await loadCatalogIndex(dbOf(req.scope), locationId))
  res.setHeader("Content-Type", "text/csv; charset=utf-8")
  res.setHeader("Content-Disposition", 'attachment; filename="stock-template.csv"')
  res.setHeader("Cache-Control", "no-store")
  res.send(csv)
}
