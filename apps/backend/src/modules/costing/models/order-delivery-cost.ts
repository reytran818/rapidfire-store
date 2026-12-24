import { model } from "@medusajs/framework/utils"

// The delivery cost of one order, snapshotted when it ships or is delivered. An override wins over any rule.
const OrderDeliveryCost = model.define("order_delivery_cost", {
  id: model.id({ prefix: "ordlv" }).primaryKey(),
  order_id: model.text(),
  override_cents: model.number().nullable(),
  // Resolved cost at snapshot time (override, else rule); null = unknown.
  cost_cents: model.number().nullable(),
  source: model.text().default("none"),
  area: model.text().nullable(),
  option_id: model.text().nullable(),
  snapshot_at: model.dateTime().nullable(),
  actor_id: model.text().nullable(),
})

export default OrderDeliveryCost
