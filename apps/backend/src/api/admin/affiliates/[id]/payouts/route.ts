import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { actorId, parseOrThrow } from "../../../../../lib/affiliate/http"
import { recordPayout } from "../../../../../lib/affiliate/payouts"
import { payoutView } from "../../../../../lib/affiliate/views"

const Body = z
  .object({
    referral_ids: z.array(z.string().min(1).max(100)).min(1).max(500),
    method: z.string().trim().min(1).max(120),
    reference: z.string().trim().max(200).nullable().optional(),
    paid_on: z.string().trim().min(8).max(40),
    note: z.string().trim().max(2000).nullable().optional(),
    amount: z.number().positive().max(10_000_000).nullable().optional(),
  })
  .strict()

// POST /admin/affiliates/:id/payouts
// Records money staff already sent by hand. The selected commissions must all be approved, and the amount (if given)
// must equal their sum to the cent. Nothing is paid automatically.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(Body, req.body)
  const paidOn = new Date(body.paid_on)
  if (Number.isNaN(paidOn.getTime()) || paidOn.getTime() > Date.now() + 86_400_000) {
    res.status(400).json({ type: "invalid_data", message: "paid_on must be a date that is not in the future" })
    return
  }
  const payout = await recordPayout(req.scope, {
    affiliateId: req.params.id,
    referralIds: body.referral_ids,
    method: body.method,
    reference: body.reference ?? null,
    paidOn,
    note: body.note ?? null,
    amount: body.amount ?? null,
    createdBy: actorId(req),
  })
  res.status(201).json({ payout: payoutView(payout) })
}
