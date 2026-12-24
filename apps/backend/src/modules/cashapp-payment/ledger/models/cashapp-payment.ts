import { model } from "@medusajs/framework/utils"

// One row per Cash App payment reference. Staff-only data (who confirmed the
// payment, the Cash App transaction id, notes) lives here and never in order
// or customer metadata, which customers can read through the store API.
// Medusa's payment / payment collection stay the source of truth for whether
// money was captured; this row is the reference registry and the audit record.
const CashAppPayment = model
  .define("cashapp_payment", {
    id: model.id({ prefix: "capay" }).primaryKey(),
    reference: model.text(),
    payment_collection_id: model.text().nullable(),
    payment_session_id: model.text().nullable(),
    payment_id: model.text().nullable(),
    order_id: model.text().nullable(),
    cashtag: model.text(),
    amount_cents: model.number(),
    currency_code: model.text(),
    status: model
      .enum(["pending", "placed", "captured", "canceled"])
      .default("pending"),
    expires_at: model.dateTime(),
    placed_at: model.dateTime().nullable(),
    // What the customer said when reporting "I've paid". Never changes payment status.
    customer_reported_name: model.text().nullable(),
    customer_reported_at: model.dateTime().nullable(),
    customer_report_count: model.number().default(0),
    // True when the report did NOT extend the auto-cancel deadline because the
    // same buyer had other open unpaid Cash App orders.
    report_grace_denied: model.boolean().default(false),
    // Who placed the order, for the open-unpaid-orders cap (lib/abuse.ts).
    // Digests only: the ledger never holds the address or IP itself.
    buyer_email_digest: model.text().nullable(),
    customer_id: model.text().nullable(),
    client_ip_digest: model.text().nullable(),
    // Durable checkout admission survives validation until completion or compensation.
    // Only cart/workflow ids and a fencing token; never buyer-supplied metadata.
    checkout_admission: model.json().nullable(),
    // Staff confirmation (Mark paid)
    captured_at: model.dateTime().nullable(),
    captured_by: model.text().nullable(),
    capture_id: model.text().nullable(),
    cashapp_txn_id: model.text().nullable(),
    staff_note: model.text().nullable(),
    // Cancellation (staff "Cancel unpaid" or the auto-cancel job)
    canceled_at: model.dateTime().nullable(),
    canceled_by: model.text().nullable(),
    cancel_reason: model.text().nullable(),
  })
  .indexes([
    { on: ["reference"], unique: true },
    { on: ["payment_collection_id"] },
    { on: ["payment_session_id"] },
    { on: ["order_id"] },
    { on: ["buyer_email_digest", "status"] },
    { on: ["customer_id", "status"] },
    { on: ["client_ip_digest", "status"] },
    // A Cash App transaction id can confirm only one order.
    { on: ["cashapp_txn_id"], unique: true, where: "cashapp_txn_id IS NOT NULL" },
  ])

export default CashAppPayment
