import { model } from "@medusajs/framework/utils"

export default model
  .define("delivery_setting", {
    id: model.id({ prefix: "delset" }).primaryKey(),
    scope: model.text(),
    data: model.json(),
    updated_by: model.text().nullable(),
  })
  .indexes([{ on: ["scope"], unique: true }])
