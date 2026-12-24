import { model } from "@medusajs/framework/utils"

// One referred order = one commission (unique per order, so event retries
// cannot double-book). Amounts are decimal major units (dollars).
//   accrued_amount    what the order earned at placement (never changes)
//   commission_amount what is owed now (accrued minus refunds / cancellation)
// pending: placed, not yet payable (unpaid, or inside the hold period)
// approved: paid, outside the hold period, not cancelled: payable
// paid: included in a payout
// reversed: cancelled or fully refunded, nothing owed
// rejected: never earns (self-referral, no commission basis)
// Staff-only data: the buyer's name, email and address are NOT copied here.
const AffiliateReferral = model
  .define("affiliate_referral", {
    id: model.id({ prefix: "affref" }).primaryKey(),
    affiliate_id: model.text(),
    code_id: model.text(),
    code_key: model.text(),
    order_id: model.text(),
    cart_id: model.text().nullable(),
    order_display_id: model.text().nullable(),
    currency_code: model.text(),
    status: model.enum(["pending", "approved", "paid", "reversed", "rejected"]).default("pending"),
    reason: model.text().nullable(),
    basis_amount: model.bigNumber(),
    rate_percent: model.float(),
    accrued_amount: model.bigNumber(),
    commission_amount: model.bigNumber(),
    refunded_ratio: model.float().default(0),
    paid_at: model.dateTime().nullable(),
    eligible_at: model.dateTime().nullable(),
    approved_at: model.dateTime().nullable(),
    payout_id: model.text().nullable(),
    paid_out_amount: model.bigNumber().nullable(),
    // Part of a later reduction (clawback) already netted against a payout.
    clawback_settled_amount: model.bigNumber().default(0),
    ordered_at: model.dateTime(),
  })
  .indexes([
    { on: ["order_id"], unique: true },
    { on: ["affiliate_id", "status"] },
    { on: ["status"] },
    { on: ["payout_id"] },
  ])

export default AffiliateReferral
