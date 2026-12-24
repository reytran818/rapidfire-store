import { model } from "@medusajs/framework/utils"
import LoyaltyLedgerEntry from "./loyalty-ledger-entry"

// One balance record per customer. Convex tracked a single dollar-equivalent
// balance (userRewards.availablePoints, 1 point = $1) that can carry cents.
// `store_credit_cents` is the single source of truth. Points are derived from
// it (cents / 100, so 12.34 points). `points_balance` is a DEPRECATED whole-
// number mirror, ROUND(store_credit_cents / 100), kept by the service in the
// same statement as the credit; nothing may read it as a balance. It is not
// dropped to avoid a destructive migration.
// Linked 1:1 to the Medusa customer (src/links/customer-loyalty-account.ts);
// `customer_id` is kept on the row so the module can resolve an account
// without crossing module boundaries.
const LoyaltyAccount = model.define("loyalty_account", {
  id: model.id({ prefix: "loyacc" }).primaryKey(),
  customer_id: model.text().unique(),
  points_balance: model.number().default(0),
  store_credit_cents: model.number().default(0),
  // Money the customer owes back: a refund or cancellation took back cash back that had already been spent. While it
  // is above zero nothing can be redeemed; the next earnings repay it. The balance itself never goes below zero.
  clawback_cents: model.number().default(0),
  tier: model.text().nullable(),
  legacy_user_id: model.text().unique().nullable(),
  metadata: model.json().nullable(),
  entries: model.hasMany(() => LoyaltyLedgerEntry, { mappedBy: "account" }),
})

export default LoyaltyAccount
