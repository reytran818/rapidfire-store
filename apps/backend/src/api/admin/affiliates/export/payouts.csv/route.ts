import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { affiliateService } from "../../../../../lib/affiliate/service"
import { payoutView } from "../../../../../lib/affiliate/views"
import { logExport } from "../../../exports/helpers"
import { toCsv } from "../../../../../modules/affiliate/lib/csv"

const PAYOUT_COLUMNS = ["Payout", "Affiliate", "Paid on", "Amount sent", "Clawback netted", "Currency", "Method", "Reference", "Commissions", "Recorded by", "Note"]

// GET /admin/affiliates/export/payouts.csv?affiliate_id=
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const service = affiliateService(req.scope)
  const affiliateId = typeof req.query.affiliate_id === "string" && req.query.affiliate_id ? req.query.affiliate_id : undefined
  const affiliates = new Map((await service.listAffiliates({}, { take: 5000 })).map((a) => [a.id, a.name]))
  const rows = (
    await service.listAffiliatePayouts(affiliateId ? { affiliate_id: affiliateId } : {}, { take: 5000, order: { paid_on: "DESC" } })
  ).map(payoutView)
  const csv = toCsv(
    PAYOUT_COLUMNS,
    rows.map((p) => [
      p.id,
      affiliates.get(p.affiliate_id) ?? p.affiliate_id,
      p.paid_on,
      p.amount.toFixed(2),
      p.clawback_netted.toFixed(2),
      p.currency_code.toUpperCase(),
      p.method,
      p.reference,
      p.referral_count,
      p.created_by,
      p.note,
    ])
  )
  await logExport(req, "affiliate-payouts", rows.length, "/admin/affiliates/export/payouts.csv")
  res.setHeader("Content-Type", "text/csv; charset=utf-8")
  res.setHeader("Content-Disposition", `attachment; filename="affiliate-payouts-${new Date().toISOString().slice(0, 10)}.csv"`)
  res.setHeader("Cache-Control", "private, no-store")
  res.send("﻿" + csv)
}
