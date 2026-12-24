import { model } from "@medusajs/framework/utils"

// One row per America/Los_Angeles day, written by the retention job BEFORE it
// deletes that day's events, so history older than VISITOR_EVENT_RETENTION_DAYS
// keeps its totals. `breakdown` holds the day's top pages, products, sources,
// devices and countries (counts only, no visitor ids).
const VisitorDailyStat = model
  .define("visitor_daily_stat", {
    id: model.text().primaryKey(),
    day: model.text(),
    visitors: model.number().default(0),
    sessions: model.number().default(0),
    new_visitors: model.number().default(0),
    returning_visitors: model.number().default(0),
    page_views: model.number().default(0),
    product_viewers: model.number().default(0),
    cart_adders: model.number().default(0),
    checkout_starters: model.number().default(0),
    purchasers: model.number().default(0),
    purchases: model.number().default(0),
    revenue: model.float().default(0),
    breakdown: model.json().nullable(),
  })
  .indexes([{ on: ["day"], unique: true }])

export default VisitorDailyStat
