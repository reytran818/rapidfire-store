import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { recordCartAttribution } from "../../../../lib/affiliate/cart-attribution"
import { parseOrThrow } from "../../../../lib/affiliate/http"

const Body = z
  .object({
    cart_id: z.string().min(5).max(100),
    code: z.string().max(64),
    // When the visitor clicked the link (from the storefront cookie). Clamped to now; refused outside the window.
    clicked_at: z.string().max(40).optional(),
    // "checkout" = the visitor typed the code at checkout.
    source: z.enum(["link", "checkout"]).default("link"),
  })
  .strict()

// POST /store/affiliates/cart { cart_id, code, clicked_at?, source? }
// Records which referral code a cart carries, SERVER-SIDE, in the affiliate module's own table (never cart metadata).
// The helper holds the native cart-id lock through completion checks and attribution merging, including for guests.
// The stored last click wins and supplies the returned code and promotion. The answer never says why a code was refused
// beyond the neutral { recorded: false }, and never returns the cart.
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(Body, req.body)
  const clicked = body.clicked_at ? new Date(body.clicked_at) : null
  const result = await recordCartAttribution(req.scope, {
    cartId: body.cart_id,
    code: body.code,
    clickedAt: clicked && !Number.isNaN(clicked.getTime()) ? clicked : null,
    source: body.source,
  })
  res.setHeader("Cache-Control", "private, no-store")
  if (!result.ok) {
    res.json({ recorded: false })
    return
  }
  res.json({ recorded: true, code: result.code.code, promotion_code: result.code.promotion_code })
}
