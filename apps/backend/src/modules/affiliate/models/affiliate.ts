import { model } from "@medusajs/framework/utils"

// A referral partner. Staff-only data (payout details, notes, the applicant's
// message) lives here and never in customer or order metadata. `customer_id`
// links an optional storefront account (plain id, no module link) that may see
// the affiliate dashboard; a customer can be linked to at most one affiliate.
const Affiliate = model
  .define("affiliate", {
    id: model.id({ prefix: "aff" }).primaryKey(),
    name: model.text(),
    // Contact email, stored trimmed; compared normalised (see lib/emails.ts).
    email: model.text(),
    customer_id: model.text().nullable(),
    status: model.enum(["pending", "active", "paused", "rejected"]).default("pending"),
    // Percent of the commission basis (7.5 = 7.5%). Null = the program default.
    commission_rate_percent: model.float().nullable(),
    payout_method: model.text().nullable(),
    payout_details: model.text().nullable(),
    notes: model.text().nullable(),
    source: model.enum(["staff", "application"]).default("staff"),
    terms_accepted_at: model.dateTime().nullable(),
    applicant_website: model.text().nullable(),
    applicant_message: model.text().nullable(),
  })
  .indexes([
    { on: ["customer_id"], unique: true, where: "customer_id IS NOT NULL" },
    { on: ["status"] },
  ])

export default Affiliate
