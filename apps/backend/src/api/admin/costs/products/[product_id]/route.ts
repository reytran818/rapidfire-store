import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { listBulkItems, listMaterials, listReceipts, loadSizeCosts } from "../../../../../lib/costing/admin"
import { dbOf } from "../../../../../lib/inventory/settle"

// GET /admin/costs/products/:product_id -> the product page "Cost" widget: each size's cost breakdown, the materials,
// the bulk items to make from, and the latest receipts of the product's stock items.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const db = dbOf(req.scope)
  const sizes = await loadSizeCosts(db, { product_id: req.params.product_id })
  const itemIds = [...new Set(sizes.flatMap((s) => s.items.map((i) => i.inventory_item_id)))]
  const receipts = (await Promise.all(itemIds.map(async (id) => ({ inventory_item_id: id, receipts: await listReceipts(db, id, 8) })))).filter((r) => r.receipts.length > 0)
  res.setHeader("Cache-Control", "private, no-store")
  res.json({ sizes, receipts, materials: await listMaterials(db), bulk_items: await listBulkItems(db) })
}
