import { model } from "@medusajs/framework/utils"
import LoyaltyAccount from "./loyalty-account"

// Append-only record of every change to a loyalty account balance.
// `created_at` is the row's built-in timestamp.
const LoyaltyLedgerEntry = model
  .define("loyalty_ledger_entry", {
    id: model.id({ prefix: "loyent" }).primaryKey(),
    account: model.belongsTo(() => LoyaltyAccount, { mappedBy: "entries" }),
    delta_points: model.number().default(0),
    delta_credit_cents: model.number().default(0),
    // Change to the account's clawback (negative = repaid). Not part of the credit sum.
    delta_clawback_cents: model.number().default(0),
    // Stable key of the event that caused the entry (`earn:<order>:<n>`, `redeem:<order>`, ...). Unique when set, so
    // a retried event can never write a second entry.
    idempotency_key: model.text().nullable(),
    reason: model.text(),
    legacy_ref: model.text().nullable(),
    metadata: model.json().nullable(),
  })
  .indexes([
    { on: ["account_id", "created_at"] },
    { on: ["legacy_ref"], where: "legacy_ref IS NOT NULL" },
    { on: ["idempotency_key"], unique: true, where: "idempotency_key IS NOT NULL" },
  ])

export default LoyaltyLedgerEntry
