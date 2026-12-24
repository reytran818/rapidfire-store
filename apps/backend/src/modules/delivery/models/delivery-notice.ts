import { model } from "@medusajs/framework/utils"

export default model
  .define("delivery_notice", {
    id: model.id({ prefix: "delmsg" }).primaryKey(),
    order_id: model.text(),
    kind: model.enum(["changed", "out"]).default("changed"),
    eta: model.text().nullable(),
    source_key: model.text().nullable(),
    start: model.text(),
    end: model.text(),
    sent_at: model.dateTime().nullable(),
  })
  .indexes([
    { on: ["sent_at"] },
    { on: ["source_key"], unique: true, where: "source_key IS NOT NULL" },
  ])
