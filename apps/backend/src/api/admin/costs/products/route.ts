import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { listBulkItems, listMaterials, loadSizeCosts } from "../../../../lib/costing/admin"
import { dbOf } from "../../../../lib/inventory/settle"

// GET /admin/costs/products -> every sellable size with unit cost, price, margin and a "cost incomplete" flag.
// Staff only (costs.view). Nothing here is reachable from /store.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const db = dbOf(req.scope)
  const sizes = await loadSizeCosts(db)
  res.setHeader("Cache-Control", "private, no-store")
  res.json({
    sizes,
    counts: { sizes: sizes.length, incomplete: sizes.filter((s) => s.cost_incomplete).length, in_house: sizes.filter((s) => s.mode === "in_house").length },
    materials: await listMaterials(db),
    bulk_items: await listBulkItems(db),
  })
}
