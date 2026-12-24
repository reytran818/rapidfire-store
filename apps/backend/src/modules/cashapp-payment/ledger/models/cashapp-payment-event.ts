import { model } from "@medusajs/framework/utils"

// Append-only audit trail for Cash App payments: who did what, when.
// actor_type: "customer" | "staff" | "system"; actor_id is the admin user id
// for staff actions. details holds small structured context (amounts, txn id).
const CashAppPaymentEvent = model
  .define("cashapp_payment_event", {
    id: model.id({ prefix: "capev" }).primaryKey(),
    cashapp_payment_id: model.text(),
    action: model.text(),
    actor_type: model.text(),
    actor_id: model.text().nullable(),
    details: model.json().nullable(),
  })
  .indexes([{ on: ["cashapp_payment_id"] }])

export default CashAppPaymentEvent
