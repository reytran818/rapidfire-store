import { model } from "@medusajs/framework/utils"

// Which referral code a cart carries. Written only by the server-side store
// route (never cart metadata, which the buyer can edit) and read by the
// order.placed subscriber. One row per cart; the last click wins.
const AffiliateCartAttribution = model
  .define("affiliate_cart_attribution", {
    id: model.id({ prefix: "affatt" }).primaryKey(),
    cart_id: model.text(),
    code_id: model.text(),
    code_key: model.text(),
    source: model.enum(["link", "checkout"]).default("link"),
    first_seen_at: model.dateTime(),
    last_seen_at: model.dateTime(),
  })
  .indexes([{ on: ["cart_id"], unique: true }])

export default AffiliateCartAttribution
