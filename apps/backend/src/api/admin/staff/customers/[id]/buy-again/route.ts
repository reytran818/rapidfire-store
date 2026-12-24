import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { isValidId, parseLimit } from "../../../../../../lib/recommendations/http"
import { buyAgain } from "../../../../../../lib/recommendations/service"

// GET /admin/staff/customers/:id/buy-again?limit=
// Read-only. The same Buy again logic the shopper sees (their paid orders, imported history included, orders
// cancelled before payment skipped) with LIVE price and stock, for the order desk to suggest a reorder.
// Answers cards (product, last size bought, current price, in stock) and the customer's three latest orders as
// ids, dates and counts. No name, email, phone or address is read or returned. Needs `customers.view`.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const customerId = req.params.id
  if (!isValidId(customerId)) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Customer not found")
  }
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as {
    graph: (args: { entity: string; fields: string[]; filters: Record<string, unknown>; pagination?: Record<string, unknown> }) => Promise<{ data: unknown[] }>
  }
  const { data } = await query.graph({ entity: "customer", fields: ["id"], filters: { id: customerId }, pagination: { take: 1 } })
  if (data.length === 0) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Customer not found")
  }
  const body = await buyAgain(req.scope, customerId, parseLimit(req.query.limit))
  res.setHeader("Cache-Control", "private, no-store")
  res.json({ customer_id: customerId, ...body })
}
