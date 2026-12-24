import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { actorId, parseOrThrow } from "../../../../../../lib/affiliate/http"
import { withholdReferral } from "../../../../../../lib/affiliate/referrals"
import { referralView } from "../../../../../../lib/affiliate/views"

const Body = z.object({ reason: z.string().trim().min(3).max(200) }).strict()

// POST /admin/affiliates/referrals/:id/withhold { reason }
// Staff withhold a pending or approved commission (fraud, a broken rule): reversed with an appended ledger adjustment,
// the referral becomes "rejected" with the reason. Refused once the commission was paid out.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(Body, req.body)
  const referral = await withholdReferral(req.scope, req.params.id, body.reason, actorId(req))
  res.json({ referral: referralView(referral) })
}
