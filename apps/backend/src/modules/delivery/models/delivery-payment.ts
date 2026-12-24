import { model } from "@medusajs/framework/utils"

// Immutable server-owned promise at payment initiation. Never payment-session data.
export default model
  .define("delivery_payment", {
    id: model.id({ prefix: "delpay" }).primaryKey(),
    collection_id: model.text(),
    cart_id: model.text(),
    enabled: model.boolean().default(true),
    needs_attention: model.boolean().default(false),
    zip: model.text(),
    start: model.text(),
    end: model.text(),
    day: model.text(),
  })
  .indexes([
    { on: ["collection_id"], unique: true },
    { on: ["cart_id"], unique: true },
  ])
