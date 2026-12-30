import { model } from "@medusajs/framework/utils"

// A display preference saved independently of the checkout rules.
export default model.define("size_comparison", {
  key: model.text().primaryKey(),
  enabled: model.boolean().default(true),
  minimum_cents: model.number().default(100),
})
