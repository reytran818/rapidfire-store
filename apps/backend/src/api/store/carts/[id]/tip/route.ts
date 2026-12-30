import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { readCartTip } from "../../../../../lib/pricing-rules/cart-tip-read"

// GET /store/carts/:id/tip: the one honest suggestion (or null). Read-only; the cart id is the capability, like the
// other cart reads. The figure comes from the same shipping-tier rule that prices the cart. Never cached.
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  res.json(await readCartTip(req.scope, req.params.id))
}
