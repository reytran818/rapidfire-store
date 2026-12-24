import { model } from "@medusajs/framework/utils"

// One row per email address that has ever been sent a non-transactional message, asked for one,
// or changed a preference. Written ONLY by server code (store routes read the customer from the auth
// token, never from the body); never customer or order metadata, which the customer can edit.
//
//   marketing: none      no marketing consent (the default)
//              pending   asked for it, has not confirmed the email we sent (double opt-in)
//              confirmed clicked the confirmation link
//   cart_reminders: abandoned-checkout reminders; on by default, the customer can turn them off
//
// Order and account emails are transactional and are not controlled by any of this.
const EmailPreference = model
  .define("email_preference", {
    id: model.id({ prefix: "emlp" }).primaryKey(),
    // Lower-cased and trimmed (normaliseEmail).
    email: model.text(),
    customer_id: model.text().nullable(),
    marketing: model.enum(["none", "pending", "confirmed"]).default("none"),
    marketing_requested_at: model.dateTime().nullable(),
    marketing_confirmed_at: model.dateTime().nullable(),
    cart_reminders: model.boolean().default(true),
    // "Email me when it's back" notices (customer switch; a request is still needed). Default on.
    stock_alerts: model.boolean().default(true),
    // Reorder reminders (marketing: only ever sent to confirmed subscribers). Default on.
    reorder_reminders: model.boolean().default(true),
    // Where the row or the last change came from: account, signup, checkout, cart, unsubscribe.
    source: model.text().nullable(),
  })
  .indexes([
    { on: ["email"], unique: true },
    { on: ["customer_id"], where: "customer_id IS NOT NULL" },
  ])

export default EmailPreference
