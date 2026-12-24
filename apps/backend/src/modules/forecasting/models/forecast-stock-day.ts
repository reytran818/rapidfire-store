import { model } from "@medusajs/framework/utils"

// Daily stock observation per inventory item at the warehouse, written by the
// nightly job. Medusa keeps no stock history; these rows are what lets the
// forecast tell "did not sell" from "could not sell" (censored demand).
const ForecastStockDay = model
  .define("forecast_stock_day", {
    id: model.id({ prefix: "fcstk" }).primaryKey(),
    inventory_item_id: model.text(),
    day: model.text(),
    stocked: model.number(),
    reserved: model.number(),
    available: model.number(),
  })
  .indexes([
    { on: ["inventory_item_id", "day"], unique: true },
    { on: ["day"] },
  ])

export default ForecastStockDay
