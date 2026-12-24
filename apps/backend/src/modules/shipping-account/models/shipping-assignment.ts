import { model } from "@medusajs/framework/utils"

// One row per order put on a shipping account. A change of account supersedes the row (superseded_at) and writes a new
// one, so an order's history stays. Match keys are KEYED DIGESTS only (lib/shipping-accounts/normalize.ts): no raw email,
// phone or address is stored here.
const ShippingAssignment = model
  .define("shipping_assignment", {
    id: model.id({ prefix: "shpasg" }).primaryKey(),
    order_id: model.text(),
    order_display_id: model.number().nullable(),
    account_id: model.text(),
    /** The order's own customer record (guest or registered). */
    order_customer_id: model.text().nullable(),
    /** The registered customer this order is linked to: the order's own account, or one matched and confirmed by staff. */
    customer_id: model.text().nullable(),
    email_digest: model.text().nullable(),
    phone_digest: model.text().nullable(),
    address_digest: model.text().nullable(),
    /** Id of the HMAC key the digests were made with (lib/shipping-accounts/normalize.ts). Null = old unkeyed digests. */
    match_key_id: model.text().nullable(),
    /** history | mixed | reassigned | new: what the rule said when staff assigned. */
    match_basis: model.text(),
    /** Comma list of the keys that matched an earlier order (customer, email, phone, address, linked). */
    match_reasons: model.text().nullable(),
    matched_order_id: model.text().nullable(),
    is_override: model.boolean().default(false),
    reason: model.text().nullable(),
    source: model.enum(["staff", "backfill"]).default("staff"),
    assigned_by: model.text().nullable(),
    superseded_at: model.dateTime().nullable(),
    superseded_by: model.text().nullable(),
    /** Set when this row is written; cleared once the order and customer module links match the rows. Still set = links need repair. */
    links_pending_at: model.dateTime().nullable(),
  })
  .indexes([
    { on: ["order_id"], unique: true, where: "superseded_at IS NULL AND deleted_at IS NULL" },
    { on: ["account_id"] },
    { on: ["customer_id"], where: "customer_id IS NOT NULL" },
    { on: ["order_customer_id"], where: "order_customer_id IS NOT NULL" },
    { on: ["email_digest"], where: "email_digest IS NOT NULL" },
    { on: ["phone_digest"], where: "phone_digest IS NOT NULL" },
    { on: ["address_digest"], where: "address_digest IS NOT NULL" },
  ])

export default ShippingAssignment
