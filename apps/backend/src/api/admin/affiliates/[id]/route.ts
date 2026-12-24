import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { AffiliateFields } from "../../../../lib/affiliate/fields"
import { findCustomerEmail } from "../../../../lib/affiliate/customers"
import { isUniqueViolation } from "../../../../lib/affiliate/errors"
import { parseOrThrow, storefrontUrl } from "../../../../lib/affiliate/http"
import { affiliateService } from "../../../../lib/affiliate/service"
import {
  allReferrals,
  clickTotals,
  codeView,
  ledgerView,
  payoutView,
  referralLink,
  referralView,
  totalsOf,
} from "../../../../lib/affiliate/views"
import { isValidEmail } from "../../../../modules/affiliate/lib/emails"

const PatchBody = z
  .object({
    name: AffiliateFields.name.optional(),
    email: AffiliateFields.email.refine(isValidEmail, "Enter a valid email").optional(),
    customer_id: AffiliateFields.customer_id.optional(),
    status: AffiliateFields.status.optional(),
    commission_rate_percent: AffiliateFields.commission_rate_percent.optional(),
    payout_method: AffiliateFields.payout_method.optional(),
    payout_details: AffiliateFields.payout_details.optional(),
    notes: AffiliateFields.notes.optional(),
  })
  .strict()

async function detail(req: AuthenticatedMedusaRequest, id: string) {
  const service = affiliateService(req.scope)
  const [affiliate] = await service.listAffiliates({ id }, { take: 1 })
  if (!affiliate) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Affiliate not found")
  }
  const [codes, referrals, ledger, payouts, clicks, settings] = await Promise.all([
    service.listAffiliateCodes({ affiliate_id: id }, { take: 200, order: { created_at: "ASC" } }),
    allReferrals(service, id),
    service.listAffiliateLedgerEntries({ affiliate_id: id }, { take: 500, order: { created_at: "DESC" } }),
    service.listAffiliatePayouts({ affiliate_id: id }, { take: 200, order: { paid_on: "DESC" } }),
    clickTotals(service, id),
    service.getSettings(),
  ])
  const base = storefrontUrl()
  return {
    affiliate: {
      ...affiliate,
      effective_rate_percent: affiliate.commission_rate_percent ?? settings.default_rate_percent,
      customer_email: affiliate.customer_id ? await findCustomerEmail(req.scope, affiliate.customer_id) : null,
    },
    codes: codes.map((c) => ({ ...codeView(c, clicks.get(c.id) ?? 0), link: referralLink(base, c.code) })),
    referrals: referrals.map(referralView),
    ledger: ledger.map(ledgerView),
    payouts: payouts.map(payoutView),
    totals: totalsOf(referrals),
    settings,
  }
}

// GET /admin/affiliates/:id
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.json(await detail(req, req.params.id))
}

// PATCH /admin/affiliates/:id
// Changing the rate or status affects future orders only: a referral keeps the rate it was placed with.
export async function PATCH(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(PatchBody, req.body)
  const service = affiliateService(req.scope)
  const [existing] = await service.listAffiliates({ id: req.params.id }, { take: 1 })
  if (!existing) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Affiliate not found")
  }
  if (body.customer_id && (await findCustomerEmail(req.scope, body.customer_id)) === undefined) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "No customer with that id")
  }
  try {
    await service.updateAffiliates({ id: existing.id, ...body })
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new MedusaError(MedusaError.Types.DUPLICATE_ERROR, "That customer account is already linked to an affiliate")
    }
    throw error
  }
  res.json(await detail(req, existing.id))
}
