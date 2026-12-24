import { model } from "@medusajs/framework/utils"

// One "Make units" run: bulk grams drawn, finished units added to a pack pool.
const CostProduction = model.define("cost_production", {
  id: model.id({ prefix: "costpr" }).primaryKey(),
  bulk_inventory_item_id: model.text(),
  pool_inventory_item_id: model.text(),
  quantity: model.number(),
  bulk_half_grams: model.number(),
  total_micro: model.bigNumber(),
  parts: model.json().nullable(),
  status: model.enum(["made", "undone"]).default("made"),
  actor_id: model.text().nullable(),
  undone_by: model.text().nullable(),
  undone_at: model.dateTime().nullable(),
})

export default CostProduction
