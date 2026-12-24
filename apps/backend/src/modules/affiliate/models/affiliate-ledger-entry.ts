import { model } from "@medusajs/framework/utils"

// Append-only commission ledger: rows are only ever inserted, never edited or
// deleted. `amount` is signed: accrual +, adjustment (refund, cancellation,
// staff correction) -, payout -. `idempotency_key` is unique, so a retried
// event or a concurrent reconcile cannot insert the same movement twice.
const AffiliateLedgerEntry = model
  .define("affiliate_ledger_entry", {
    id: model.id({ prefix: "affled" }).primaryKey(),
    affiliate_id: model.text(),
    referral_id: model.text().nullable(),
    payout_id: model.text().nullable(),
    kind: model.enum(["accrual", "adjustment", "payout"]),
    amount: model.bigNumber(),
    currency_code: model.text(),
    reason: model.text().nullable(),
    created_by: model.text().nullable(),
    idempotency_key: model.text(),
  })
  .indexes([
    { on: ["idempotency_key"], unique: true },
    { on: ["affiliate_id", "created_at"] },
    { on: ["referral_id"] },
  ])

export default AffiliateLedgerEntry
