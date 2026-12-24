import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { scalarQuantity, totalQuantities } from "../../../../../lib/forecasting/quantities"
import { loadLatest, runView } from "../../helpers"

// GET /admin/forecasting/products/:product_id
// Every inventory item the product draws on (one for shared pools), with the
// weekly velocity series, the step-by-step reasoning and the plan.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const productId = req.params.product_id
  const { run, items } = await loadLatest(req)
  const mine = items.filter((i) => i.product_id === productId || i.product_ids.includes(productId))
  const quantities = {
    available: totalQuantities(mine, (i) => i.available),
    suggested_qty: totalQuantities(mine, (i) => i.suggested_qty),
    units_sold: totalQuantities(mine, (i) => i.units_sold),
  }
  res.json({
    run: runView(run),
    product_id: productId,
    items: mine,
    totals: {
      quantities,
      available: scalarQuantity(quantities.available),
      suggested_qty: scalarQuantity(quantities.suggested_qty),
      units_sold: scalarQuantity(quantities.units_sold),
      needs_reorder: mine.filter((i) => i.needs_reorder).length,
    },
  })
}
