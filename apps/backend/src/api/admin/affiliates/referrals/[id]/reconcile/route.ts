import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { reconcileReferral } from "../../../../../../lib/affiliate/referrals"
import { affiliateService } from "../../../../../../lib/affiliate/service"
import { referralView } from "../../../../../../lib/affiliate/views"

// POST /admin/affiliates/referrals/:id/reconcile: re-check one referral against its order now.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const outcome = await reconcileReferral(req.scope, req.params.id)
  if (!outcome) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Referral not found")
  }
  const [referral] = await affiliateService(req.scope).listAffiliateReferrals({ id: req.params.id }, { take: 1 })
  res.json({ referral: referralView(referral), changed: outcome.changed })
}
