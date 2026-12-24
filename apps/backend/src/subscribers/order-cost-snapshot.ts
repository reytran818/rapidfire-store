import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { orderIdOfPayment } from "../lib/loyalty/earning"
import { dbOf } from "../lib/inventory/settle"
import { snapshotDeliveryCost, snapshotPaidOrder } from "../lib/costing/snapshot"

// Cost follows the order (see "Cost and profit" in CLAUDE.md), staff only:
//  payment.captured / order.placed -> if the order is now paid, the cost of each line is snapshotted once
//  shipment.created / delivery.created -> the delivery cost of the order is snapshotted
// Idempotent, and the 15-minute job (jobs/snapshot-order-costs.ts) repairs anything missed. Nothing here is sent anywhere.
type Data = { id?: string; no_notification?: boolean }

export default async function orderCostSnapshot({ event, container }: SubscriberArgs<Data>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const db = dbOf(container)
    if (event.name === "payment.captured" && event.data.id) {
      const orderId = await orderIdOfPayment(container, event.data.id)
      if (orderId) await snapshotPaidOrder(db, orderId)
    } else if (event.name === "order.placed" && event.data.id) {
      await snapshotPaidOrder(db, event.data.id)
    } else if ((event.name === "shipment.created" || event.name === "delivery.created") && event.data.id) {
      // These events carry a fulfillment id.
      const rows = (await db.raw(`select order_id from order_fulfillment where fulfillment_id = ? and deleted_at is null`, [event.data.id])) as { rows?: Array<{ order_id: string }> } | Array<{ order_id: string }>
      for (const row of Array.isArray(rows) ? rows : (rows.rows ?? [])) await snapshotDeliveryCost(db, row.order_id)
    }
  } catch (error) {
    logger.error(`[costs] ${event.name} snapshot failed: ${(error as Error).message}`)
  }
}

export const config: SubscriberConfig = {
  event: ["payment.captured", "order.placed", "shipment.created", "delivery.created"],
  context: { subscriberId: "order-cost-snapshot" },
}
