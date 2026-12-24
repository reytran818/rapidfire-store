import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { countWaiting } from "../../../lib/stock-alerts/waiting"

// GET /admin/stock-alerts?product_ids=a,b: how many shoppers are waiting for a back-in-stock email, per product.
// Counts only: no addresses, no customer ids. A demand signal for the Buying and Low stock pages.

const MAX_PRODUCTS = 200

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const raw = (req.query as Record<string, unknown>).product_ids
  const ids = (typeof raw === "string" ? raw : "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
  if (ids.length > MAX_PRODUCTS || ids.some((id) => id.length > 80)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, `product_ids: at most ${MAX_PRODUCTS} ids`)
  }
  res.setHeader("Cache-Control", "private, no-store")
  const waiting = await countWaiting(req.scope as never, ids)
  res.json({ counts: waiting.by_product, total: waiting.total })
}
