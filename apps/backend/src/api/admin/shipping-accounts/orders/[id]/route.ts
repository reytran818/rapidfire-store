import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { annotateAudit } from "../../../../../lib/staff/gate"
import { parseOrThrow, userIdOf } from "../../../../../lib/staff/http"
import { assignOrder, orderView } from "../../../../../lib/shipping-accounts/service"

// The order's shipping account: the suggestion and why, the current account and its history.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  res.json(await orderView(req.scope, req.params.id))
}

// Put the order on an account. Another account than the customer's needs a typed reason (logged as an override).
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(
    z.object({ account_id: z.string().min(1).max(80), reason: z.string().max(500).nullable().optional(), confirm_customer_id: z.string().max(80).nullable().optional() }).strict(),
    req.body
  )
  const result = await assignOrder(req.scope, { order_id: req.params.id, ...body, actor: userIdOf(req) })
  annotateAudit(res, {
    summary: result.unchanged ? "unchanged" : result.is_override ? `override to ${body.account_id}` : `assigned ${body.account_id}`,
    changes: { account_id: body.account_id, override: result.is_override, reason: result.assignment.reason ?? null, confirmed_customer: body.confirm_customer_id ?? null },
  })
  res.json(result)
}
