import { model } from "@medusajs/framework/utils"

// Staff settings of the honest cart tip, saved independently of the checkout rules. Default ON.
export default model.define("cart_tip", {
  key: model.text().primaryKey(),
  enabled: model.boolean().default(true),
  max_price_cents: model.number().default(2500),
  excluded_product_handles: model.json().default([] as never),
  excluded_category_handles: model.json().default([] as never),
})
