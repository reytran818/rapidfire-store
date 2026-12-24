import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { actorId, parseOrThrow } from "../../../../../../lib/affiliate/http"
import { ensureAccount, loggerOf, loyaltyService } from "../../../../../../lib/loyalty/service"

const Body = z
  .object({
    // Signed: positive adds credit, negative takes it away.
    amount_cents: z
      .number()
      .int()
      .refine((n) => n !== 0, "Enter an amount")
      .refine((n) => Math.abs(n) <= 1_000_000, "Amount is too large for one adjustment"),
    reason: z.string().trim().min(3, "A reason is required").max(200),
    // One per form submit: a double click or a retry writes one entry.
    request_id: z.string().trim().min(8).max(64).optional(),
  })
  .strict()

// POST /admin/loyalty/customers/:customer_id/adjust: staff add or take away store credit. The reason is required and, with
// the staff user and the time, goes into the append-only ledger. A take-away is limited to the credit not reserved on a
// customer's carts, and the balance can never go below zero.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(Body, req.body)
  const customerId = req.params.customer_id
  const service = loyaltyService(req.scope)
  const account = await ensureAccount(req.scope, customerId)
  const result = await service.adjust({
    account_id: account.id,
    delta_credit_cents: body.amount_cents,
    reason: "admin_adjustment",
    protect_reservations: true,
    idempotency_key: body.request_id ? `admin:${customerId}:${body.request_id}` : null,
    metadata: { actor_id: actorId(req), note: body.reason },
  })
  loggerOf(req.scope).info(
    `[rewards] staff ${actorId(req) ?? "?"} adjusted account ${account.id} by ${body.amount_cents} cents${result.duplicate ? " (repeat of an earlier request)" : ""}`
  )
  res.json({ entry_id: result.entry.id, duplicate: result.duplicate, summary: await service.summarize(account.id) })
}
