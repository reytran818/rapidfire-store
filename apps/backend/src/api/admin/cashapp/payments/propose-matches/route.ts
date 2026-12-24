import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { parseOrThrow } from "../../../../../lib/staff/http"
import { loadCashAppConfig } from "../../../../../modules/cashapp-payment/lib/config"
import { proposeMatches } from "../../../../../modules/cashapp-payment/lib/propose-matches"
import { listAwaitingCashApp } from "../../../../../modules/cashapp-payment/lib/views"

const Body = z.object({ statement: z.string().min(1).max(200_000) }).strict()

// POST /admin/cashapp/payments/propose-matches { statement }
//
// READ-ONLY. Paste lines of a Cash App statement; each line with an amount or a reference is matched against the awaiting
// list. Only an unambiguous incoming amount with one known reference can propose a payment; uncertain lines need staff. Nothing is captured, noted or
// changed: the founder or a manager confirms with "Mark paid" (amount to the cent, txn id, per-payment lock). Needs
// payments.view, so the matching role can propose without being able to mark paid. The statement is not stored or logged.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { statement } = parseOrThrow(Body, req.body)
  const awaiting = await listAwaitingCashApp(req.scope, loadCashAppConfig(process.env), new Date())
  const proposals = proposeMatches(
    statement,
    awaiting
      .filter((p) => p.status === "awaiting_payment")
      .map((p) => ({ payment_id: p.payment_id, order_id: p.order_id, display_id: p.display_id, reference: p.reference, amount_cents: p.amount_cents }))
  )
  res.json({ proposals, count: proposals.length })
}
