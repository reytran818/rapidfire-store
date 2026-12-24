import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { orderDeliveryView } from "../../../lib/delivery/orders"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { dbOf } from "../../../lib/inventory/settle"
import { groupPickList } from "../../../lib/packing/group"
import { loadPackOrderStatuses, splitPackLines } from "../../../lib/packing/status"
import { loadPackLines, MAX_PACK_ORDERS } from "../../../lib/packing/load"
import { loadOrderStages } from "../../../lib/packing/stages"
import { loadBrandNames, type QueryLike } from "../../../lib/recommendations/sources"
import { parseOrThrow } from "../inventory-ops/helpers"

const QuerySchema = z.object({
  order_ids: z
    .string()
    .min(1)
    .transform((v) => [...new Set(v.split(",").map((s) => s.trim()).filter(Boolean))])
    .pipe(z.array(z.string().max(80)).min(1).max(MAX_PACK_ORDERS)),
})

// GET /admin/packing-list?order_ids=order_1,order_2
// The unfulfilled lines of the selected orders grouped by category then brand (pick list), plus the
// same lines per order (pack list). Order numbers and quantities only: no customer details. It is a
// GET because it changes nothing, so a fulfilment-only role can print it.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const q = parseOrThrow(QuerySchema, req.query)
  const db = dbOf(req.scope)
  const [allLines, statuses, brandNames, stages] = await Promise.all([
    loadPackLines(db, q.order_ids),
    loadPackOrderStatuses(db, q.order_ids),
    loadBrandNames(req.scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryLike).catch(() => ({}) as Record<string, string>),
    loadOrderStages(dbOf(req.scope), { orderIds: q.order_ids }),
  ])
  // The list decides what may be packed: canceled, draft, archived and imported orders are dropped; an unpaid order stays in
  // the per-order section flagged unpaid and is left out of the combined pick list, so nobody picks it by mistake.
  const { shown, pick, unpaid_order_ids, dropped } = splitPackLines(allLines, statuses)
  const lines = pick
  // strain_profile.brands holds slugs; show the brand's name where the category metadata has one.
  const named = lines.map((l) => ({ ...l, brand: l.brand ? (brandNames[l.brand] ?? l.brand) : null }))
  const grouped = groupPickList(named)
  const facts = new Map(stages.orders.map((o) => [o.id, o]))
  const unpaid = new Set(unpaid_order_ids)
  const perOrder = groupPickList(shown).orders
  const orders = await Promise.all(
    perOrder.map(async (order) => ({
      ...order,
      paid: facts.get(order.order_id)?.paid ?? null,
      stage: facts.get(order.order_id)?.stage ?? null,
      order_status: facts.get(order.order_id)?.order_status ?? null,
      provider_id: statuses.get(order.order_id)?.provider_id ?? null,
      delivery_window: (await orderDeliveryView(req.scope, order.order_id))?.label ?? null,
    }))
  )
  res.json({ generated_at: new Date().toISOString(), ...grouped, orders, unpaid_count: unpaid.size, dropped, skipped_order_ids: q.order_ids.filter((id) => !perOrder.some((o) => o.order_id === id)) })
}
