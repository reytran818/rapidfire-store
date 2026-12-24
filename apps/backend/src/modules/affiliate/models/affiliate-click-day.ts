import { model } from "@medusajs/framework/utils"

// Landing count per code per day. A number only: no IP, no visitor id.
// (The storefront dedupes per visitor per day with its own cookie.)
const AffiliateClickDay = model
  .define("affiliate_click_day", {
    id: model.id({ prefix: "affclk" }).primaryKey(),
    code_id: model.text(),
    affiliate_id: model.text(),
    day: model.text(),
    count: model.number().default(0),
  })
  .indexes([{ on: ["code_id", "day"], unique: true }, { on: ["affiliate_id"] }])

export default AffiliateClickDay
