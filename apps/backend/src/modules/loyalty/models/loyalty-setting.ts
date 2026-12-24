import { model } from "@medusajs/framework/utils"

// Rewards programme settings, one row (key "default"). OFF until the owner confirms the defaults
// (docs/owner-decisions.md). Defaults live in lib/settings.ts.
const LoyaltySetting = model.define("loyalty_setting", {
  key: model.text().primaryKey(),
  program_enabled: model.boolean().default(false),
  program_enabled_since: model.dateTime().nullable(),
  earn_tiers: model.json().nullable(),
  earn_multiplier_percent: model.number().default(100),
  hold_days: model.number().default(0),
  min_redeem_order_cents: model.number().default(5000),
  max_redeem_percent: model.number().default(100),
  min_cash_due_cents: model.number().default(100),
})

export default LoyaltySetting
