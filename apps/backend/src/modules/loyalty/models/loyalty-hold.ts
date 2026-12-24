import { model } from "@medusajs/framework/utils"

// Store credit set aside for a cart. A hold stops the same credit being applied to a second cart or checkout; it turns
// into a ledger debit when the order is placed (`consumed`, with `order_id`) and is `released` when the credit is
// removed from the cart or the cart is abandoned. At most one active hold per cart.
const LoyaltyHold = model
  .define("loyalty_hold", {
    id: model.id({ prefix: "loyhld" }).primaryKey(),
    account_id: model.text(),
    customer_id: model.text(),
    cart_id: model.text(),
    amount_cents: model.number(),
    status: model.enum(["active", "consumed", "released"]).default("active"),
    order_id: model.text().nullable(),
    credit_line_id: model.text().nullable(),
  })
  .indexes([
    { on: ["cart_id"], unique: true, where: "status = 'active'" },
    { on: ["account_id", "status"] },
    { on: ["order_id"], where: "order_id IS NOT NULL" },
  ])

export default LoyaltyHold
