import { model } from "@medusajs/framework/utils"

// A "Email me when it's back" request: one row per address and variant (unique index). Written only by server
// code. Lifecycle:
//   pending    a guest asked; nothing is stored as active until the confirmation link is used
//   active     confirmed (signed-in customers start here); live for STOCK_ALERT_TTL_DAYS from confirmation
//   sent       the one back-in-stock email went out; the request is closed
//   cancelled  the address suppressed mail or the customer turned stock alerts off
//   expired    not confirmed or restocked within its lifetime
// The address is the customer's account email (signed in) or the one typed by a guest, lower-cased.
const StockAlert = model
  .define("stock_alert", {
    id: model.id({ prefix: "stka" }).primaryKey(),
    email: model.text(),
    customer_id: model.text().nullable(),
    product_id: model.text(),
    variant_id: model.text(),
    status: model.enum(["pending", "active", "sent", "cancelled", "expired"]).default("pending"),
    requested_at: model.dateTime(),
    confirmed_at: model.dateTime().nullable(),
    expires_at: model.dateTime().nullable(),
    notified_at: model.dateTime().nullable(),
  })
  .indexes([
    { on: ["email", "variant_id"], unique: true },
    { on: ["status", "expires_at"] },
    { on: ["product_id", "status"] },
  ])

export default StockAlert
