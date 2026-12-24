import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { affiliateService } from "../../../../../lib/affiliate/service"
import { allReferrals, referralView } from "../../../../../lib/affiliate/views"
import { logExport } from "../../../exports/helpers"
import { toCsv } from "../../../../../modules/affiliate/lib/csv"

const COMMISSION_COLUMNS = [
  "Affiliate",
  "Code",
  "Order",
  "Ordered",
  "Status",
  "Currency",
  "Basis",
  "Rate %",
  "Accrued",
  "Commission now",
  "Paid out",
  "Approved at",
  "Payout",
  "Reason",
]

// GET /admin/affiliates/export/commissions.csv?affiliate_id=&status=
// One row per referral. Cells are guarded against spreadsheet formulas (names and codes are typed by people).
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const service = affiliateService(req.scope)
  const affiliateId = typeof req.query.affiliate_id === "string" && req.query.affiliate_id ? req.query.affiliate_id : undefined
  const status = typeof req.query.status === "string" && req.query.status ? req.query.status : undefined
  const affiliates = new Map((await service.listAffiliates({}, { take: 5000 })).map((a) => [a.id, a.name]))
  const referrals = (await allReferrals(service, affiliateId)).filter((r) => !status || r.status === status).map(referralView)
  const csv = toCsv(
    COMMISSION_COLUMNS,
    referrals.map((r) => [
      affiliates.get(r.affiliate_id) ?? r.affiliate_id,
      r.code,
      r.order_display_id ?? r.order_id,
      r.ordered_at,
      r.status,
      r.currency_code.toUpperCase(),
      r.basis_amount.toFixed(2),
      r.rate_percent,
      r.accrued_amount.toFixed(2),
      r.commission_amount.toFixed(2),
      r.paid_out_amount === null ? "" : r.paid_out_amount.toFixed(2),
      r.approved_at,
      r.payout_id,
      r.reason,
    ])
  )
  await logExport(req, "affiliate-commissions", referrals.length, "/admin/affiliates/export/commissions.csv")
  res.setHeader("Content-Type", "text/csv; charset=utf-8")
  res.setHeader("Content-Disposition", `attachment; filename="affiliate-commissions-${new Date().toISOString().slice(0, 10)}.csv"`)
  res.setHeader("Cache-Control", "private, no-store")
  res.send("﻿" + csv)
}
