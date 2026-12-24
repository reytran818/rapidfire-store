import { model } from "@medusajs/framework/utils"

// Per inventory item forecast of one run. Filter columns are real columns;
// the full ForecastItem (reasons, series) lives in `data`. Only the last few
// runs keep item rows (KEEP_ITEM_RUNS).
const ForecastItemRow = model
  .define("forecast_item", {
    id: model.id({ prefix: "fcitem" }).primaryKey(),
    run_id: model.text(),
    inventory_item_id: model.text(),
    product_id: model.text(),
    brand_slug: model.text().nullable(),
    category_id: model.text().nullable(),
    needs_reorder: model.boolean().default(false),
    confidence: model.text(),
    suggested_qty: model.number().default(0),
    days_of_cover: model.float().nullable(),
    flags: model.array().default([]),
    data: model.json(),
  })
  .indexes([
    { on: ["run_id"] },
    { on: ["run_id", "product_id"] },
    { on: ["inventory_item_id"] },
  ])

export default ForecastItemRow
