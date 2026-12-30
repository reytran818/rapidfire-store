import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { publicShopInfo } from "../../../lib/shop-settings/public"

// GET /store/shop-info: the few settings the shop itself shows or follows (contact channels, hours, the New window,
// the dashboard block order). Only a fixed list of keys, plain text, nothing else; no secret ever.
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=60")
  res.json(await publicShopInfo(req.scope))
}
