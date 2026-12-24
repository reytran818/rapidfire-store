import { model } from "@medusajs/framework/utils"

// Staff-editable forecasting settings. One row per scope: "global" holds the
// ForecastSettings (half-life, coverage, service level, default lead time,
// per-brand lead times and pack sizes). Validated in src/lib/forecasting/settings.ts.
const ForecastSetting = model
  .define("forecast_setting", {
    id: model.id({ prefix: "fcset" }).primaryKey(),
    scope: model.text(),
    data: model.json(),
    updated_by: model.text().nullable(),
  })
  .indexes([{ on: ["scope"], unique: true }])

export default ForecastSetting
