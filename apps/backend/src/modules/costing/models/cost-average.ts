import { model } from "@medusajs/framework/utils"

// The current weighted average per inventory item: value_micro / units = micro-cents per inventory unit.
const CostAverage = model.define("cost_average", {
  inventory_item_id: model.text().primaryKey(),
  value_micro: model.bigNumber(),
  units: model.number(),
  last_receipt_id: model.text().nullable(),
  last_supplier: model.text().nullable(),
})

export default CostAverage
