import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { affiliateService } from "../../../../../lib/affiliate/service"
import { reconcileOrder } from "../../../../../lib/affiliate/referrals"
import { referralView } from "../../../../../lib/affiliate/views"

async function readReferral(req: AuthenticatedMedusaRequest) {
  const service = affiliateService(req.scope)
  const [referral] = await service.listAffiliateReferrals({ order_id: req.params.order_id }, { take: 1 })
  if (!referral) return { referral: null }
  const [affiliate] = await service.listAffiliates({ id: referral.affiliate_id }, { take: 1 })
  const [code] = await service.listAffiliateCodes({ id: referral.code_id }, { take: 1 })
  return {
    referral: referralView(referral),
    affiliate: affiliate ? { id: affiliate.id, name: affiliate.name, status: affiliate.status } : null,
    code: code?.code ?? referral.code_key,
  }
}

// GET /admin/affiliates/orders/:order_id: the referral on an order, for the order-page widget. READ ONLY: it never
// reconciles (a GET is open to read-only roles and is not in the activity log). Status is kept current by the
// order events and the hourly job; use POST below for an on-demand refresh.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.json(await readReferral(req))
}

// POST /admin/affiliates/orders/:order_id: bring the referral up to date now (cancellation, refunds, payment, hold
// period), then return it. Writes ledger rows, so it needs affiliates.manage and is audited like every admin write.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const service = affiliateService(req.scope)
  const [referral] = await service.listAffiliateReferrals({ order_id: req.params.order_id }, { take: 1 })
  if (referral) await reconcileOrder(req.scope, req.params.order_id).catch(() => null)
  res.json(await readReferral(req))
}
