import { model } from "@medusajs/framework/utils"

// One row per cart that was sent (or tried to be sent) an abandoned-checkout reminder. Powers the
// "Abandoned carts" admin list and the recovery stats. The cart itself stays in the cart module.
//   active     reminders may still be sent (at most 2)
//   recovered  the cart was completed after a reminder
//   stopped    no further reminder will be sent (see stop_reason)
const AbandonedCart = model
  .define("abandoned_cart", {
    id: model.id({ prefix: "abc" }).primaryKey(),
    cart_id: model.text(),
    email: model.text(),
    customer_id: model.text().nullable(),
    currency_code: model.text().nullable(),
    item_count: model.number().default(0),
    // Cart total at the last reminder, whole cents (display only).
    value_cents: model.number().default(0),
    status: model.enum(["active", "recovered", "stopped"]).default("active"),
    stop_reason: model.text().nullable(),
    reminders_sent: model.number().default(0),
    send_failures: model.number().default(0),
    first_reminder_at: model.dateTime().nullable(),
    last_reminder_at: model.dateTime().nullable(),
    recovered_at: model.dateTime().nullable(),
    recovered_order_id: model.text().nullable(),
    recovered_value_cents: model.number().nullable(),
    // The NEW cart the reminder link created (the link never reopens the original cart): its completion counts as recovery.
    restored_cart_id: model.text().nullable(),
  })
  .indexes([{ on: ["cart_id"], unique: true }, { on: ["status"] }])

export default AbandonedCart
