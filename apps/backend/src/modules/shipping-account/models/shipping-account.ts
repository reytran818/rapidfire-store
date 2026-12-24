import { model } from "@medusajs/framework/utils"

// A carrier account the store ships on. STAFF ONLY. Holds a title, the carrier, a nickname, a short reference (the last
// 4 digits or an internal label) and notes. NEVER a carrier password, API key or full account number: the routes refuse
// them (lib/shipping-accounts/account-input.ts). Linked to orders and customers (src/links/shipping-account-*.ts).
const ShippingAccount = model
  .define("shipping_account", {
    id: model.id({ prefix: "shpacc" }).primaryKey(),
    title: model.text(),
    carrier: model.text(),
    nickname: model.text().nullable(),
    reference: model.text().nullable(),
    status: model.enum(["active", "paused", "retired"]).default("active"),
    notes: model.text().nullable(),
    created_by: model.text().nullable(),
    updated_by: model.text().nullable(),
  })
  .indexes([{ on: ["title"], unique: true, where: "deleted_at IS NULL" }])

export default ShippingAccount
