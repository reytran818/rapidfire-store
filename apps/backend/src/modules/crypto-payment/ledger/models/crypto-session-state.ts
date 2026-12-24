import { model } from "@medusajs/framework/utils"

// Server-only bookkeeping for one crypto payment session, kept out of the
// session's `data` because the store cart API returns that data to anyone
// holding the cart id. One row per session that ever had a transaction hash
// submitted. The background re-check job pages through these rows instead of
// payment sessions (lib/recheck.ts), and staff find orphaned payments here.
//
// status:
// - idle: hashes were submitted but none is being tracked (all rejected so far)
// - awaiting: `tx_hash` was submitted but is not mined yet
// - confirming: `tx_hash` is mined with the exact amount, waiting for confirmations
// - verified: the payment is verified (signed); the cart still has to be completed
// - completed: the cart was completed (by the customer or the job)
// - flagged: completing the cart failed for good; staff must act
// - closed: the tracked hash can never pay this session (rejected, expired, used elsewhere)
// - orphaned: the payment session was deleted while it held a submitted or verified hash
// - expired: the tracked hash was never mined within the 3 h re-check window
const CryptoSessionState = model
  .define("crypto_session_state", {
    id: model.id({ prefix: "css" }).primaryKey(),
    payment_session_id: model.text(),
    payment_collection_id: model.text().nullable(),
    cart_id: model.text().nullable(),
    chain: model.text().nullable(),
    /** The hash currently tracked for this session. */
    tx_hash: model.text().nullable(),
    /** The exact quoted amount (smallest unit) the tracked hash must pay. */
    amount: model.text().nullable(),
    status: model
      .enum([
        "idle",
        "awaiting",
        "confirming",
        "verified",
        "completed",
        "flagged",
        "closed",
        "orphaned",
        "expired",
      ])
      .default("idle"),
    /** Distinct normalized hashes ever submitted for this session (rate limit). */
    submitted_hashes: model.json().nullable(),
    /** Start of the 3 h re-check window. Set once, never moved. */
    first_submitted_at: model.dateTime().nullable(),
    verified_at: model.dateTime().nullable(),
    completion_attempts: model.number().default(0),
    /** Last internal error (completion failure, rejection reason). Staff only. */
    last_error: model.text().nullable(),
    flagged_at: model.dateTime().nullable(),
    orphaned_at: model.dateTime().nullable(),
    /** What was on the session when it was deleted (chain, hash, amount, ids). */
    orphan: model.json().nullable(),
    /** When the crypto-payment.staff-action-required event was emitted for this row (once). */
    alerted_at: model.dateTime().nullable(),
  })
  .indexes([
    { on: ["payment_session_id"], unique: true },
    { on: ["status", "first_submitted_at"] },
    { on: ["payment_collection_id"] },
  ])

export default CryptoSessionState
