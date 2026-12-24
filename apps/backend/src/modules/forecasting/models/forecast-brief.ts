import { model } from "@medusajs/framework/utils"

// The weekly buying brief, one row per ISO week (Monday in America/Los_Angeles).
// `text` is what was shown and emailed: the AI rewrite when it passed number
// validation, else the deterministic version (always kept in deterministic_text).
const ForecastBrief = model
  .define("forecast_brief", {
    id: model.id({ prefix: "fcbrf" }).primaryKey(),
    week_key: model.text(),
    run_id: model.text().nullable(),
    built_at: model.dateTime(),
    source: model.enum(["ai", "deterministic"]),
    text: model.text(),
    deterministic_text: model.text(),
    facts: model.json(),
    ai: model.json().nullable(),
    email: model.json().nullable(),
  })
  .indexes([{ on: ["week_key"], unique: true }])

export default ForecastBrief
