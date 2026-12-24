import { model } from "@medusajs/framework/utils"

const RecommendationSnapshot = model.define("recommendation_snapshot", {
  id: model.text().primaryKey(),
  built_at: model.dateTime(),
  payload: model.json(),
})

export default RecommendationSnapshot
