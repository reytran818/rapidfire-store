import { refusePending } from "../../../../../../modules/loyalty/lib/friends"
import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { annotateAudit } from "../../../../../../lib/staff/gate"
import { parseOrThrow } from "../../../../../../lib/affiliate/http"
import { loyaltyService } from "../../../../../../lib/loyalty/service"

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { id } = parseOrThrow(z.object({ id: z.string().uuid() }), req.params)
  const { reason } = parseOrThrow(z.object({
    reason: z.enum(["duplicate_account", "shared_household", "eligibility_failed", "suspected_abuse"]),
  }).strict(), req.body)
  const changed = await loyaltyService(req.scope).friendTransaction(db => refusePending(db, id, reason))
  if (!changed) return res.status(409).json({ message: "This referral is no longer pending." })
  annotateAudit(res, {
    action: "friend_referrals.refused", targetType: "friend_referral", targetId: id,
    summary: `Referral refused: ${reason.replaceAll("_", " ")}`, changes: { reason },
  })
  res.json({ ok: true })
}
