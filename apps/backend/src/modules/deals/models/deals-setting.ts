import { model } from "@medusajs/framework/utils"

// "Deals & fees" settings, one row (key "default"). Everything is OFF until the owner confirms
// (docs/owner-decisions.md). Defaults are the previous app's values.
const DealsSetting = model.define("deals_setting", {
  key: model.text().primaryKey(),
  first_order_free_shipping_enabled: model.boolean().default(false),
  first_order_min_subtotal_cents: model.number().default(4900),
  crypto_discount_enabled: model.boolean().default(false),
  crypto_discount_percent: model.float().default(5),
  cashapp_fee_enabled: model.boolean().default(false),
  cashapp_fee_percent: model.float().default(5),
  promotion_caps_enabled: model.boolean().default(true),
  // Mix-and-match deals: a fixed price that saves more than this percent only WARNS staff (0 = never warn).
  deal_max_saving_percent: model.float().default(40),
  promotion_caps: model.json().default([{ code: "FIRE20", max_discount_cents: 10000 }] as unknown as Record<string, unknown>),
})

export default DealsSetting
