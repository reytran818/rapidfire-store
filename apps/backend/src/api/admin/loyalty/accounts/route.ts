import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { parseOrThrow } from "../../../../lib/affiliate/http"

const Query = z.object({
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
})

// GET /admin/loyalty/accounts?q=&limit=&offset=: customers with their rewards balance, richest first (staff only).
// `q` searches the customer's email and name; without it the accounts holding the most credit come first.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { q, limit, offset } = parseOrThrow(Query, req.query)
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data, metadata } = await query.graph({
    entity: "customer",
    fields: [
      "id",
      "email",
      "first_name",
      "last_name",
      "loyalty_account.id",
      "loyalty_account.store_credit_cents",
      "loyalty_account.clawback_cents",
    ],
    filters: q ? ({ q } as never) : {},
    pagination: { take: limit, skip: offset, order: { created_at: "DESC" } },
  })
  const rows = (data as Array<{
    id: string
    email: string | null
    first_name: string | null
    last_name: string | null
    loyalty_account?: { id: string; store_credit_cents: number; clawback_cents?: number } | null
  }>)
    .map((c) => ({
      customer_id: c.id,
      email: c.email,
      name: [c.first_name, c.last_name].filter(Boolean).join(" ") || null,
      store_credit_cents: c.loyalty_account?.store_credit_cents ?? 0,
      clawback_cents: c.loyalty_account?.clawback_cents ?? 0,
    }))
    .sort((a, b) => b.store_credit_cents - a.store_credit_cents)
  res.json({ accounts: rows, count: metadata?.count ?? rows.length, limit, offset })
}
