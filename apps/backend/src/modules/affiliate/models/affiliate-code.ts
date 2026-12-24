import { model } from "@medusajs/framework/utils"

// A referral code. `code_key` is the lower-case form and is unique, so
// "Spring" and "SPRING" are the same code. A referral changes no price unless
// staff attach a Medusa promotion code (`promotion_code`), which the storefront
// then applies to the cart; nothing else about a referral touches pricing.
const AffiliateCode = model
  .define("affiliate_code", {
    id: model.id({ prefix: "affcode" }).primaryKey(),
    affiliate_id: model.text(),
    code: model.text(),
    code_key: model.text(),
    active: model.boolean().default(true),
    promotion_code: model.text().nullable(),
  })
  .indexes([{ on: ["code_key"], unique: true }, { on: ["affiliate_id"] }])

export default AffiliateCode
