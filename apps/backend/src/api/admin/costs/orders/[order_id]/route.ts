import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { effectiveLineCost, orderCost } from "../../../../../lib/costing/cogs"
import { microToCents } from "../../../../../lib/costing/micro"
import { rowsOf } from "../../../../../lib/inventory/ledger-store"
import { dbOf } from "../../../../../lib/inventory/settle"

// GET /admin/costs/orders/:order_id -> the order page "Cost" widget: cost snapshot per line, delivery cost and profit.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const db = dbOf(req.scope)
  const orderId = req.params.order_id
  const [order] = rowsOf(await db.raw(`select id from "order" where id = ? and deleted_at is null`, [orderId]))
  if (!order) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Order not found.")
  const lines = rowsOf(
    await db.raw(
      `select s.line_item_id, s.quantity, s.cost_micro::text as cost_micro, s.parts, s.supplier, s.reason, li.product_title, li.variant_title,
              (li.unit_price * s.quantity)::float8 as revenue, coalesce(oi.return_received_quantity, 0)::float8 as returned
         from cost_sale_snapshot s join "order" o on o.id = s.order_id
         left join order_line_item li on li.id = s.line_item_id
         left join order_item oi on oi.item_id = s.line_item_id and oi.order_id = s.order_id and oi.version = o.version and oi.deleted_at is null
        where s.order_id = ? and s.deleted_at is null order by li.product_title`,
      [orderId]
    )
  )
  const snaps = lines.map((l) => ({ quantity: Number(l.quantity), cost_micro: l.cost_micro === null ? null : Number(l.cost_micro), returned_quantity: Number(l.returned) }))
  const total = orderCost(snaps)
  const [delivery] = rowsOf(await db.raw(`select override_cents, cost_cents, source, area, snapshot_at from order_delivery_cost where order_id = ? and deleted_at is null`, [orderId]))
  const [charged] = rowsOf(
    await db.raw(
      `select coalesce(sum(sm.amount), 0)::float8 as charged from order_shipping os join "order" o on o.id = os.order_id and o.version = os.version
         join order_shipping_method sm on sm.id = os.shipping_method_id where os.order_id = ? and os.deleted_at is null`,
      [orderId]
    )
  )
  res.setHeader("Cache-Control", "private, no-store")
  res.json({
    order_id: orderId,
    snapshotted: lines.length > 0,
    cost_known: total.known,
    cogs_cents: microToCents(total.cost_micro),
    unknown_lines: total.unknown_lines,
    lines: lines.map((l, i) => {
      const cost = effectiveLineCost(snaps[i])
      return { line_item_id: l.line_item_id, title: [l.product_title, l.variant_title].filter(Boolean).join(" - "), quantity: Number(l.quantity), returned: Number(l.returned), cost_cents: cost === null ? null : microToCents(cost), supplier: l.supplier ?? null, reason: l.reason ?? null, revenue_cents: Math.round(Number(l.revenue ?? 0) * 100) }
    }),
    shipping_charged_cents: Math.round(Number(charged?.charged ?? 0) * 100),
    delivery: delivery ? { override_cents: delivery.override_cents === null ? null : Number(delivery.override_cents), cost_cents: delivery.cost_cents === null ? null : Number(delivery.cost_cents), source: delivery.source, area: delivery.area ?? null, snapshot_at: delivery.snapshot_at ?? null } : null,
  })
}
