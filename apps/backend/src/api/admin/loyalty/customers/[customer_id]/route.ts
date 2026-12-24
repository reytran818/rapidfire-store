import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { parseOrThrow } from "../../../../../lib/affiliate/http"
import { findAccount, LEDGER_REASON_LABELS, loyaltyService } from "../../../../../lib/loyalty/service"

const Query = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
})

// GET /admin/loyalty/customers/:customer_id: the customer's balance, what is reserved, pending and owed back, the earnings
// per order and the full ledger (newest first) with who made each manual adjustment. Staff only.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { limit, offset } = parseOrThrow(Query, req.query)
  const customerId = req.params.customer_id
  const service = loyaltyService(req.scope)
  const account = await findAccount(req.scope, customerId)
  if (!account) {
    res.json({ account: null, summary: null, entries: [], earnings: [], count: 0 })
    return
  }
  const [summary, entries, count, earnings] = await Promise.all([
    service.summarize(account.id),
    service.listLoyaltyLedgerEntries({ account_id: account.id }, { take: limit, skip: offset, order: { created_at: "DESC" } }),
    service.listAndCountLoyaltyLedgerEntries({ account_id: account.id }, { take: 1 }).then(([, c]) => c),
    service.listLoyaltyEarnings({ account_id: account.id }, { take: 50, order: { created_at: "DESC" } }),
  ])
  const actorIds = [
    ...new Set(entries.map((e) => (e.metadata as { actor_id?: string } | null)?.actor_id).filter((id): id is string => !!id)),
  ]
  const actors = new Map<string, string>()
  if (actorIds.length) {
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({ entity: "user", fields: ["id", "email"], filters: { id: actorIds } })
    for (const u of data as Array<{ id: string; email: string }>) actors.set(u.id, u.email)
  }
  res.json({
    account: { id: account.id, customer_id: customerId },
    summary,
    count,
    entries: entries.map((e) => {
      const meta = (e.metadata ?? {}) as { actor_id?: string; note?: string; order_id?: string; order_display_id?: string | null }
      return {
        id: e.id,
        created_at: e.created_at,
        reason: e.reason,
        label: LEDGER_REASON_LABELS[e.reason] ?? e.reason,
        delta_credit_cents: e.delta_credit_cents,
        delta_clawback_cents: e.delta_clawback_cents ?? 0,
        note: meta.note ?? null,
        order_id: meta.order_id ?? null,
        order_display_id: meta.order_display_id ?? null,
        by: meta.actor_id ? (actors.get(meta.actor_id) ?? meta.actor_id) : null,
      }
    }),
    earnings: earnings.map((e) => ({
      id: e.id,
      order_id: e.order_id,
      order_display_id: e.order_display_id,
      basis_cents: e.basis_cents,
      rate_percent: e.rate_percent,
      earned_cents: e.earned_cents,
      target_cents: e.target_cents,
      applied_cents: e.applied_cents,
      status: e.status,
      release_at: e.release_at,
      created_at: e.created_at,
    })),
  })
}

