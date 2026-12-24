import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { rowsOf } from "../lib/inventory/ledger-store"
import { dbOf } from "../lib/inventory/settle"
import { snapshotDeliveryCost, snapshotPaidOrder } from "../lib/costing/snapshot"

// Every 15 minutes: snapshots the line costs of paid orders (last 14 days) that are missing any line (also repairs a run that stopped midway or a line added after payment), and the delivery cost of
// shipped or delivered orders (last 30 days) that have none. Idempotent; a pass that finds nothing writes nothing.
export default async function snapshotOrderCosts(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const db = dbOf(container)
  try {
    const paid = rowsOf(
      await db.raw(
        `select o.id from "order" o
          where o.deleted_at is null and o.is_draft_order = false and o.status <> 'canceled' and o.created_at > now() - interval '14 days'
            and exists (select 1 from order_payment_collection opc join payment_collection pc on pc.id = opc.payment_collection_id and pc.deleted_at is null
                         where opc.order_id = o.id and opc.deleted_at is null and pc.status = 'completed')
            and (select count(*) from cost_sale_snapshot s where s.order_id = o.id and s.deleted_at is null)
                < (select count(*) from order_item oi where oi.order_id = o.id and oi.version = o.version and oi.deleted_at is null)
          limit 200`
      )
    )
    let lines = 0
    for (const o of paid) lines += (await snapshotPaidOrder(db, o.id)).lines
    // Orders recorded as "delivery cost unknown" are looked at again only once some rule exists.
    const hasRules = rowsOf(await db.raw(`select 1 from delivery_cost_rule where deleted_at is null limit 1`)).length > 0
    const shipped = rowsOf(
      await db.raw(
        `select distinct of.order_id as id from order_fulfillment of join fulfillment f on f.id = of.fulfillment_id and f.deleted_at is null
          where of.deleted_at is null and (f.shipped_at is not null or f.delivered_at is not null) and f.created_at > now() - interval '30 days'
            and not exists (select 1 from order_delivery_cost d where d.order_id = of.order_id and d.deleted_at is null and d.snapshot_at is not null ${hasRules ? "and d.source <> 'none'" : ""})
          limit 200`
      )
    )
    for (const o of shipped) await snapshotDeliveryCost(db, o.id)
    if (lines || shipped.length) logger.info(`[costs] snapshots: ${paid.length} paid orders (${lines} lines), ${shipped.length} delivery costs`)
  } catch (error) {
    logger.error(`[costs] snapshot job failed: ${(error as Error).message}`)
  }
}

export const config = {
  name: "snapshot-order-costs",
  schedule: "*/15 * * * *",
}
