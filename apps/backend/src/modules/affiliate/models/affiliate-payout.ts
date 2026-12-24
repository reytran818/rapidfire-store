import { model } from "@medusajs/framework/utils"

// A payout staff recorded. Nothing is paid automatically: this row is the
// record of money that was sent by hand.
const AffiliatePayout = model
  .define("affiliate_payout", {
    id: model.id({ prefix: "affpay" }).primaryKey(),
    affiliate_id: model.text(),
    // Money actually sent: the selected commissions minus any clawback netted.
    amount: model.bigNumber(),
    clawback_netted: model.bigNumber().default(0),
    currency_code: model.text(),
    method: model.text(),
    reference: model.text().nullable(),
    paid_on: model.dateTime(),
    note: model.text().nullable(),
    created_by: model.text().nullable(),
    referral_count: model.number().default(0),
  })
  .indexes([{ on: ["affiliate_id", "paid_on"] }])

export default AffiliatePayout
