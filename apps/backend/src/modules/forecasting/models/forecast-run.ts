import { model } from "@medusajs/framework/utils"

// One row per forecast build (nightly job or "Rebuild now"): the summary the
// Buying page's tiles read, and the settings it was built with.
const ForecastRun = model
  .define("forecast_run", {
    id: model.id({ prefix: "fcrun" }).primaryKey(),
    built_at: model.dateTime(),
    trigger: model.text(),
    item_count: model.number(),
    duration_ms: model.number(),
    summary: model.json(),
    settings: model.json(),
  })
  .indexes([{ on: ["built_at"] }])

export default ForecastRun
