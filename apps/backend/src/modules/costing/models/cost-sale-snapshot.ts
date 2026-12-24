import { model } from "@medusajs/framework/utils"

// The cost of one order line at the moment the order was paid. Never rewritten when later receipts change the average.
const CostSaleSnapshot = model.define("cost_sale_snapshot", {
  id: model.id({ prefix: "costsn" }).primaryKey(),
  order_id: model.text(),
  line_item_id: model.text(),
  variant_id: model.text().nullable(),
  product_id: model.text().nullable(),
  quantity: model.number(),
  // Whole-line cost in micro-cents; null = unknown at the time.
  cost_micro: model.bigNumber().nullable(),
  // { bulk_micro, materials_micro, labour_micro } for the whole line.
  parts: model.json().nullable(),
  supplier: model.text().nullable(),
  reason: model.text().nullable(),
})

export default CostSaleSnapshot
