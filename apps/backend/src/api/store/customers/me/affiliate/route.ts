import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { storefrontUrl } from "../../../../../lib/affiliate/http"
import { affiliateService } from "../../../../../lib/affiliate/service"
import {
  allReferrals,
  clickTotals,
  dashboardReferralView,
  iso,
  num,
  referralLink,
  totalsOf,
} from "../../../../../lib/affiliate/views"

// GET /store/customers/me/affiliate
// The affiliate dashboard for the signed-in customer linked to an affiliate (staff link them in the admin).
// The customer comes only from the auth token. Referrals show a masked order number, date, commission and status:
// never the buyer's name, email, address or the order id. Clicks are a count.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const customerId = req.auth_context?.actor_id
  if (!customerId) {
    throw new MedusaError(MedusaError.Types.UNAUTHORIZED, "Customer authentication required")
  }
  const service = affiliateService(req.scope)
  res.setHeader("Cache-Control", "private, no-store")
  const [affiliate] = await service.listAffiliates({ customer_id: customerId }, { take: 1 })
  if (!affiliate) {
    res.json({ affiliate: null })
    return
  }
  const settings = await service.getSettings()
  const [codes, clicks, referrals, payouts] = await Promise.all([
    service.listAffiliateCodes({ affiliate_id: affiliate.id }, { take: 100, order: { created_at: "ASC" } }),
    clickTotals(service, affiliate.id),
    allReferrals(service, affiliate.id),
    service.listAffiliatePayouts({ affiliate_id: affiliate.id }, { take: 100, order: { paid_on: "DESC" } }),
  ])
  const base = storefrontUrl()
  const totals = totalsOf(referrals)
  res.json({
    affiliate: {
      name: affiliate.name,
      status: affiliate.status,
      rate_percent: affiliate.commission_rate_percent ?? settings.default_rate_percent,
      hold_days: settings.hold_days,
      window_days: settings.attribution_window_days,
    },
    codes: codes.map((c) => ({
      code: c.code,
      active: c.active,
      link: referralLink(base, c.code),
      clicks: clicks.get(c.id) ?? 0,
    })),
    clicks: codes.reduce((sum, c) => sum + (clicks.get(c.id) ?? 0), 0),
    totals: {
      pending: totals.pending,
      approved: totals.approved,
      paid: totals.paid,
      clawback: totals.clawback,
      balance: totals.balance,
      currency_code: totals.currency_code,
    },
    referrals: referrals
      .filter((r) => r.status !== "rejected")
      .slice(0, 100)
      .map(dashboardReferralView),
    payouts: payouts.map((p) => ({
      id: p.id,
      amount: num(p.amount),
      currency_code: p.currency_code,
      method: p.method,
      paid_on: iso(p.paid_on),
    })),
  })
}
