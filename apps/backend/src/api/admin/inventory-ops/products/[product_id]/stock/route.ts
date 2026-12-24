import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { loadProductStock } from "../../../../../../lib/inventory/low-stock/run"

// GET /admin/inventory-ops/products/:product_id/stock
// The product's inventory items at the warehouse with alert levels (for the product page widget and the order
// desk). Each item lists its sizes with the whole units that can be sold now (`sizes[].purchasable_units`; a size that
// draws on several items, i.e. a kit, carries the SAME answer on every item: the scarcest component) and a
// `state`: out | low | ok, or no_stock_level (no level at the warehouse: unknown, not out), not_managed, not_listed.
// Only this product's inventory items are read.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { items, default_threshold } = await loadProductStock(req.scope, req.params.product_id)
  res.json({
    default_threshold,
    items: items.map((item) => ({
      ...item,
      sizes: item.sizes.map((size) => ({
        ...size,
        required_quantity_unit: item.stock_unit === "half_gram" ? "half_gram" : "inventory_unit",
        purchasable_unit: "variant",
      })),
    })),
  })
}
