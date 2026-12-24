import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { findCustomerEmail } from "../../../lib/affiliate/customers"
import { parseOrThrow } from "../../../lib/affiliate/http"
import { loadAll, pageFromQuery } from "../../../lib/admin/paging"
import { isUniqueViolation } from "../../../lib/affiliate/errors"
import { AffiliateFields } from "../../../lib/affiliate/fields"
import { affiliateService } from "../../../lib/affiliate/service"
import { allReferrals, clickTotals, totalsOf } from "../../../lib/affiliate/views"
import { cleanCode, codeKey, randomCode } from "../../../modules/affiliate/lib/codes"
import { isValidEmail } from "../../../modules/affiliate/lib/emails"

const text = (max: number) => z.string().trim().max(max)

const CreateBody = z
  .object({
    name: AffiliateFields.name,
    email: AffiliateFields.email.refine(isValidEmail, "Enter a valid email"),
    customer_id: AffiliateFields.customer_id.optional(),
    status: AffiliateFields.status.default("active"),
    commission_rate_percent: AffiliateFields.commission_rate_percent.optional(),
    payout_method: AffiliateFields.payout_method.optional(),
    payout_details: AffiliateFields.payout_details.optional(),
    notes: AffiliateFields.notes.optional(),
    code: text(32).optional(),
    promotion_code: text(100).nullable().optional(),
  })
  .strict()

// GET /admin/affiliates?q=&status=&limit=&offset=
// Affiliates with their balances, codes and landing counts, plus program totals. One page (50 by default, max 200)
// with the total count of matching affiliates.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const service = affiliateService(req.scope)
  const q = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : ""
  const status = typeof req.query.status === "string" && req.query.status ? req.query.status : null
  const filters: Record<string, unknown> = status ? { status } : {}
  const all = await loadAll((skip, take) =>
    service.listAffiliates(filters, { skip, take, order: { created_at: "DESC", id: "DESC" } })
  )
  const matching = q
    ? all.filter((a) => `${a.name} ${a.email}`.toLowerCase().includes(q))
    : all
  const referrals = await allReferrals(service)
  const clicks = await clickTotals(service)
  const codes = await loadAll((skip, take) => service.listAffiliateCodes({}, { skip, take }))
  const { limit, offset } = pageFromQuery(req.query as Record<string, unknown>, { defaultLimit: 50, maxLimit: 200 })

  const byAffiliate = new Map<string, any[]>()
  for (const r of referrals) {
    byAffiliate.set(r.affiliate_id, [...(byAffiliate.get(r.affiliate_id) ?? []), r])
  }
  const page = matching.slice(offset, offset + limit).map((a) => {
    const mine = codes.filter((c) => c.affiliate_id === a.id)
    return {
      id: a.id,
      name: a.name,
      email: a.email,
      status: a.status,
      source: a.source,
      customer_id: a.customer_id,
      commission_rate_percent: a.commission_rate_percent,
      codes: mine.map((c) => c.code),
      clicks: mine.reduce((sum, c) => sum + (clicks.get(c.id) ?? 0), 0),
      totals: totalsOf(byAffiliate.get(a.id) ?? []),
      created_at: a.created_at,
    }
  })
  res.json({
    affiliates: page,
    count: matching.length,
    limit,
    offset,
    pending_applications: all.filter((a) => a.status === "pending").length,
    totals: totalsOf(referrals),
    settings: await service.getSettings(),
  })
}

// POST /admin/affiliates: create an affiliate (active by default) with a first code.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(CreateBody, req.body)
  const service = affiliateService(req.scope)
  if (body.customer_id && (await findCustomerEmail(req.scope, body.customer_id)) === undefined) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "No customer with that id")
  }
  const wanted = body.code ? cleanCode(body.code) : null
  if (body.code && !wanted) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "A code is 3 to 32 letters, digits, - or _")
  }
  const first = wanted ?? randomCode()
  if ((await service.listAffiliateCodes({ code_key: codeKey(first)! }, { take: 1 })).length) {
    throw new MedusaError(MedusaError.Types.DUPLICATE_ERROR, "That code is already taken")
  }
  let affiliate
  try {
    affiliate = await service.createAffiliates({
      name: body.name,
      email: body.email,
      customer_id: body.customer_id ?? null,
      status: body.status,
      commission_rate_percent: body.commission_rate_percent ?? null,
      payout_method: body.payout_method ?? null,
      payout_details: body.payout_details ?? null,
      notes: body.notes ?? null,
      source: "staff",
    })
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new MedusaError(MedusaError.Types.DUPLICATE_ERROR, "That customer account is already linked to an affiliate")
    }
    throw error
  }
  const code = await service.createAffiliateCodes({
    affiliate_id: affiliate.id,
    code: first,
    code_key: codeKey(first)!,
    active: true,
    promotion_code: body.promotion_code ?? null,
  })
  res.status(201).json({ affiliate, code })
}
