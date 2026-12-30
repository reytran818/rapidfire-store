import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { parseOrThrow } from "../../../../../../lib/affiliate/http"
import { loyaltyService } from "../../../../../../lib/loyalty/service"
import { loadRewardsOrder } from "../../../../../../lib/loyalty/order-load"
import { observeOrder } from "../../../../../../lib/friend-rewards/order"
import { settingsSchema } from "../../../../../../lib/friend-rewards/rules"

/**
 * Staff only (customers.view). What the friend-referral programme holds for ONE order: the state of the claim and, for a
 * refused one, the code of the reason (limit reached, same phone or address ...), plus the programme minimum and what the
 * order still counts for, so the refund form can warn before a refund takes the order under it. Nothing about the friend
 * or the inviter leaves here, and the shopper has no route to it.
 */
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  const { order_id } = parseOrThrow(z.object({ order_id: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/) }), req.params)
  const claim = await loyaltyService(req.scope).friendTransaction(async (db) => {
    const [row] = await db.execute<Array<{ state: string; reason: string | null; terms: unknown }>>(
      "select state, reason, terms from friend_reward where order_id = ? order by joined_at desc limit 1", [order_id])
    return row ?? null
  })
  if (!claim) return res.json({ claim: null })
  const terms = settingsSchema.safeParse(claim.terms)
  let remaining: number | null = null
  // Only a live claim can still be lost to a refund; a refused or taken-back one needs no figure.
  if (terms.success && ["ordered", "pending", "earned"].includes(claim.state)) {
    const order = await loadRewardsOrder(req.scope, order_id).catch(() => null)
    remaining = order ? observeOrder(order, order.customer?.id ?? "", false, null).remaining : null
  }
  res.json({
    claim: { state: claim.state, reason: claim.reason },
    minimum_cents: terms.success ? terms.data.minimum : null,
    remaining_cents: remaining,
  })
}
