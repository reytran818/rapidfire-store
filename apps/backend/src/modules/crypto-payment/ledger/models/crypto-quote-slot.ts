import { model } from "@medusajs/framework/utils"

// One row per exact amount currently promised to a customer. Every crypto
// quote adds a random "dust" offset to the order total; the unique
// (chain, token, address, amount) index is what guarantees that no two open
// quotes ask for the same exact amount, so a transfer can match one quote only.
// A row is held until `hold_until` (`not_after`, i.e. quote expiry + the
// late-payment grace in force at quote time, + a cool-down) and is then
// deleted by the next allocation on the same wallet.
const CryptoQuoteSlot = model
  .define("crypto_quote_slot", {
    id: model.id({ prefix: "cqs" }).primaryKey(),
    chain: model.text(),
    token: model.text(),
    address: model.text(),
    /** Exact amount in the token's smallest unit (base + dust). */
    amount: model.text(),
    /** The dust part of `amount`, in the token's smallest unit. */
    dust: model.text(),
    /** Order total in USD cents the quote covers. */
    usd_cents: model.text(),
    /** USD price per coin used for native assets (null for stablecoins). */
    price_usd: model.text().nullable(),
    payment_session_id: model.text(),
    /** Lets a replacement session for the same cart keep the same amount. */
    payment_collection_id: model.text().nullable(),
    quoted_at: model.dateTime(),
    expires_at: model.dateTime(),
    /** Last accepted block time (expiry + grace at quote time); null on old rows. */
    not_after: model.dateTime().nullable(),
    hold_until: model.dateTime(),
  })
  .indexes([
    { on: ["chain", "token", "address", "amount"], unique: true },
    { on: ["chain", "token", "address", "hold_until"] },
    { on: ["payment_collection_id"] },
    { on: ["payment_session_id"] },
  ])

export default CryptoQuoteSlot
