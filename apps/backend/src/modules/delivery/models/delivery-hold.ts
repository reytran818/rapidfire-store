import { model } from "@medusajs/framework/utils"

export default model
  .define("delivery_hold", {
    id: model.id({ prefix: "delhld" }).primaryKey(),
    cart_id: model.text(),
    order_id: model.text().nullable(),
    zip: model.text(),
    start: model.text(),
    end: model.text(),
    day: model.text(),
    expires_at: model.dateTime().nullable(),
    released_at: model.dateTime().nullable(),
    needs_attention: model.boolean().default(false),
    attention_reason: model.text().nullable(),
    eta: model.text().nullable(),
  })
  .indexes([
    { on: ["cart_id"], unique: true },
    { on: ["order_id"], unique: true, where: "order_id IS NOT NULL" },
    { on: ["start", "end"] },
    { on: ["day"] },
  ])
