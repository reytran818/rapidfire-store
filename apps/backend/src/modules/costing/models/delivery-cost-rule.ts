import { model } from "@medusajs/framework/utils"

// What delivering an order costs the store (not the fee the customer pays). area / option_id null = any.
const DeliveryCostRule = model.define("delivery_cost_rule", {
  id: model.id({ prefix: "dlvcr" }).primaryKey(),
  area: model.text().nullable(),
  option_id: model.text().nullable(),
  cost_cents: model.number(),
})

export default DeliveryCostRule
