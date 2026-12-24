import { model } from "@medusajs/framework/utils"

// "Report this review". `reporter_key` is a keyed hash of the signed-in customer id or the client IP, never the raw
// value, so one reader counts once per review. Staff see the count and the reasons, not who reported.
const ReviewReport = model
  .define("review_report", {
    id: model.id({ prefix: "revrep" }).primaryKey(),
    review_id: model.text(),
    reporter_key: model.text(),
    reason: model.enum(["health_claim", "offensive", "spam", "personal_info", "other"]).default("other"),
  })
  .indexes([{ on: ["review_id", "reporter_key"], unique: true }, { on: ["review_id"] }])

export default ReviewReport
