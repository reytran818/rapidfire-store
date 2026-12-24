import { model } from "@medusajs/framework/utils"

// Singleton lifecycle settings (key "default") and internal recovery-scan checkpoints.
// Staff saves update only their allow-listed fields, preserving the checkpoints.
const LifecycleSetting = model.define("email_lifecycle_setting", {
  key: model.text().primaryKey(),
  // Internal job checkpoint, excluded from the staff settings read/write allow-lists.
  recovery_reconcile_failed: model.boolean().default(false),
  recovery_checked_at: model.dateTime().nullable(),
  recovery_scan_cursor: model.text().nullable(),
  recovery_scan_upper_id: model.text().nullable(),
  // Off until the owner confirms (docs/owner-decisions.md). Turning it on stamps abandoned_enabled_at: carts
  // last touched before that moment are never reminded, so enabling it cannot mail a backlog.
  abandoned_enabled: model.boolean().default(false),
  abandoned_enabled_at: model.dateTime().nullable(),
  abandoned_first_delay_hours: model.number().default(24),
  abandoned_second_delay_hours: model.number().default(72),
  // true (default): only people with confirmed marketing consent get reminders. false: anyone who typed an email at
  // checkout (CAN-SPAM opt-out model) until they unsubscribe; widen only after counsel (owner decision E2).
  abandoned_require_opt_in: model.boolean().default(true),
  // "Your account is ready" email for new storefront registrations.
  welcome_enabled: model.boolean().default(true),
  // Optional promotion code printed in the welcome email (must exist as an active Medusa promotion).
  welcome_coupon_code: model.text().nullable(),
  // Cash App payment reminder before the order is auto-cancelled.
  cashapp_reminder_enabled: model.boolean().default(true),
  cashapp_reminder_hours_before: model.number().default(24),
  // Reorder reminders to confirmed subscribers (src/lib/stock-alerts/reorder-runner.ts). Off until the owner decides.
  reorder_reminders_enabled: model.boolean().default(false),
  // Promotional email campaigns (admin "Email campaigns"). Off until staff switch it on; nothing is sent while false.
  campaigns_enabled: model.boolean().default(false),
})

export default LifecycleSetting
