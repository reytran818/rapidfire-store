import { model } from "@medusajs/framework/utils"

// One row per paid order that earned cash back (unique order_id: the idempotency of earning). The ledger holds what
// was credited; this row holds the maths and the pending state:
//   earned_cents   accrued when the order was first seen paid (basis x rate)
//   target_cents   earned less the refund share (0 when cancelled); the pending amount while `pending`
//   applied_cents  net amount moved into the balance so far, repaid clawback included (credits minus reversals)
//   pending until `release_at`, then spendable; later refunds reduce `applied_cents` through ledger entries.
const LoyaltyEarning = model
  .define("loyalty_earning", {
    id: model.id({ prefix: "loyern" }).primaryKey(),
    account_id: model.text(),
    customer_id: model.text(),
    order_id: model.text(),
    order_display_id: model.text().nullable(),
    basis_cents: model.number(),
    rate_percent: model.float(),
    earned_cents: model.number(),
    // What the customer should hold from this order now: earned less the refund share, 0 when cancelled.
    target_cents: model.number().default(0),
    applied_cents: model.number().default(0),
    // Ledger movements written so far; part of each entry's idempotency key (`earn:<order>:<seq>`).
    seq: model.number().default(0),
    status: model.enum(["pending", "available", "reversed"]).default("pending"),
    paid_at: model.dateTime().nullable(),
    release_at: model.dateTime().nullable(),
  })
  .indexes([
    { on: ["order_id"], unique: true },
    { on: ["account_id", "status"] },
  ])

export default LoyaltyEarning
