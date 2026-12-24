import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import type { ICustomerModuleService, IOrderModuleService } from "@medusajs/framework/types"
import { z } from "@medusajs/framework/zod"
import { parseOrThrow } from "../../../../../lib/staff/http"

// Read-only candidate lookup. Never merge guest records or adopt history on an email match.
// Every page reports ambiguity from the total candidate count, including candidates on other pages.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { q, limit, offset } = parseOrThrow(z.object({
    q: z.string().trim().min(2).max(120),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  }), req.query)
  const customers = req.scope.resolve<ICustomerModuleService>(Modules.CUSTOMER)
  const orders = req.scope.resolve<IOrderModuleService>(Modules.ORDER)
  const literal = (value: string) => value.replace(/[\\%_]/g, "\\$&")
  const filters = q.includes("@")
    ? { email: { $ilike: literal(q) } }
    : { $and: q.split(/\s+/).map((word) => ({ $or: [
      { first_name: { $ilike: `%${literal(word)}%` } },
      { last_name: { $ilike: `%${literal(word)}%` } },
    ] })) }
  const [rows, count] = await customers.listAndCountCustomers(filters, {
    select: ["id", "has_account"], take: limit, skip: offset, order: { id: "ASC" },
  })
  const candidates = await Promise.all(rows.map(async (customer) => {
    // Medusa supports this model field although FilterableOrderProps omits it.
    const orderFilters = { customer_id: customer.id, is_draft_order: false }
    const [, orderCount] = await orders.listAndCountOrders(
      orderFilters, { select: ["id"], take: 1 },
    )
    return { customer_id: customer.id, has_account: customer.has_account, order_count: orderCount }
  }))
  res.setHeader("Cache-Control", "private, no-store")
  res.json({ candidates, count, ambiguous: count > 1, limit, offset, next_offset: offset + rows.length < count ? offset + rows.length : null })
}
