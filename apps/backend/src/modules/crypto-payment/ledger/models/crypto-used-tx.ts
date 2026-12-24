import { model } from "@medusajs/framework/utils"

// One row per on-chain transaction that has been attached to a payment
// session. The unique (chain, tx_hash) index is what makes "one hash pays for
// one session" hold even under concurrent requests. A hash submitted before it
// is mined is reserved too (status "pending", received_amount null), so no
// other session can claim it while it waits for a block.
const CryptoUsedTx = model
  .define("crypto_used_tx", {
    id: model.id({ prefix: "ctx" }).primaryKey(),
    chain: model.text(),
    tx_hash: model.text(),
    payment_session_id: model.text(),
    token: model.text(),
    address: model.text(),
    expected_amount: model.text(),
    received_amount: model.text().nullable(),
    status: model.enum(["pending", "confirmed"]).default("pending"),
  })
  .indexes([
    { on: ["chain", "tx_hash"], unique: true },
    { on: ["payment_session_id"] },
  ])

export default CryptoUsedTx
