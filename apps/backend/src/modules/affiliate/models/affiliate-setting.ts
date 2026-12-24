import { model } from "@medusajs/framework/utils"

// Program defaults, one row (key "default"). Replaced as a whole on save.
const AffiliateSetting = model.define("affiliate_setting", {
  key: model.text().primaryKey(),
  // Off until the owner confirms the defaults (DECISIONS.md).
  program_enabled: model.boolean().default(false),
  default_rate_percent: model.float().default(10),
  attribution_window_days: model.number().default(30),
  hold_days: model.number().default(30),
  allow_checkout_code: model.boolean().default(true),
  accept_applications: model.boolean().default(false),
})

export default AffiliateSetting
