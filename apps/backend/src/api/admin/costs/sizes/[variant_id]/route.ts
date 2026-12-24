import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { loadSizeCosts } from "../../../../../lib/costing/admin"
import { saveSizeProfile } from "../../../../../lib/costing/mutations"
import { SizeProfileBody } from "../../../../../lib/costing/validators"
import { dbOf } from "../../../../../lib/inventory/settle"
import { parseOrThrow } from "../../../inventory-ops/helpers"

// PUT /admin/costs/sizes/:variant_id { mode, bulk_inventory_item_id?, bulk_grams_per_unit?, labour?, materials[] }
// How a size is made: bought ready to sell, or packaged in house. Changes FUTURE unit costs only; past sales keep
// the cost snapshotted when they were paid.
export async function PUT(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(SizeProfileBody, req.body)
  const db = dbOf(req.scope)
  const productId = await saveSizeProfile(db, req.params.variant_id, {
    mode: body.mode,
    bulk_inventory_item_id: body.bulk_inventory_item_id ?? null,
    bulk_half_grams_per_unit: body.bulk_grams_per_unit == null ? null : Math.round(body.bulk_grams_per_unit * 2),
    labour_micro: body.labour ?? null,
    materials: body.materials,
  })
  res.json({ sizes: await loadSizeCosts(db, { product_id: productId }) })
}
