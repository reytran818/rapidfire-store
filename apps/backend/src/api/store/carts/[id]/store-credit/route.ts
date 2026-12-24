import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { parseOrThrow } from "../../../../../lib/affiliate/http"
import { applyStoreCredit, getCartCreditState, removeStoreCredit } from "../../../../../lib/loyalty/cart-credit"

// Store credit on a cart (see "Loyalty" in CLAUDE.md). The cart id plus the customer token are the capability; the
// customer comes from the token only. The amount is clamped server-side to what the cart and the account allow.
//
//   GET    /store/carts/:id/store-credit   state (and a repair of drift); signed out, only the cash-back preview
//   POST   /store/carts/:id/store-credit   { amount_cents?: int, all?: true }  apply
//   DELETE /store/carts/:id/store-credit   remove
const ApplyBody = z
  .object({
    amount_cents: z.number().int().min(1).max(100_000_000).optional(),
    all: z.boolean().optional(),
  })
  .strict()
  .refine((b) => b.all === true || b.amount_cents !== undefined, { message: "Give amount_cents or all" })

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const customerId = req.auth_context?.actor_id ?? null
  res.json({ store_credit: await getCartCreditState(req.scope, req.params.id, customerId) })
}

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(ApplyBody, req.body)
  const customerId = req.auth_context?.actor_id
  if (!customerId) {
    res.status(401).json({ type: "unauthorized", message: "Sign in to use store credit" })
    return
  }
  const state = await applyStoreCredit(req.scope, {
    cartId: req.params.id,
    customerId,
    requestedCents: body.all ? null : (body.amount_cents as number),
  })
  res.json({ store_credit: state })
}

export async function DELETE(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const customerId = req.auth_context?.actor_id
  if (!customerId) {
    res.status(401).json({ type: "unauthorized", message: "Sign in to use store credit" })
    return
  }
  res.json({ store_credit: await removeStoreCredit(req.scope, { cartId: req.params.id, customerId }) })
}
