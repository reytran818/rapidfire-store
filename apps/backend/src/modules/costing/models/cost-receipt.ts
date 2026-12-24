import { model } from "@medusajs/framework/utils"

// Append-only: one row per receipt that carried (or lacked) a cost, plus one "undo" row per reversed receipt.
// `before_*` / `after_*` are the weighted average (value in micro-cents over inventory units) around the receipt.
const CostReceipt = model.define("cost_receipt", {
  id: model.id({ prefix: "costrc" }).primaryKey(),
  inventory_item_id: model.text(),
  // The restock import that brought the stock, or the production run that made it.
  import_id: model.text().nullable(),
  production_id: model.text().nullable(),
  kind: model.enum(["receipt", "undo"]).default("receipt"),
  // False: stock arrived with no cost entered (shown as "cost unknown").
  costed: model.boolean().default(true),
  units: model.number(),
  total_micro: model.bigNumber(),
  before_value_micro: model.bigNumber().nullable(),
  before_units: model.number().nullable(),
  after_value_micro: model.bigNumber().nullable(),
  after_units: model.number().nullable(),
  supplier: model.text().nullable(),
  cost_note: model.text().nullable(),
  actor_id: model.text().nullable(),
  reverses_id: model.text().nullable(),
})

export default CostReceipt
