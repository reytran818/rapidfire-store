import { model } from "@medusajs/framework/utils"

// The suppression list: addresses that must receive NO non-transactional email (marketing, reminders,
// welcome offers). Every such send checks it (src/lib/email/marketing.ts). Transactional mail (orders,
// account links, payment instructions) is never blocked by it.
//   unsubscribed  the person used an unsubscribe link (the only reason a confirmed re-subscribe may clear)
//   bounce / complaint  from a provider (cleared only by staff)
//   manual        staff added it
const EmailSuppression = model
  .define("email_suppression", {
    id: model.id({ prefix: "emls" }).primaryKey(),
    email: model.text(),
    reason: model.enum(["unsubscribed", "bounce", "complaint", "manual"]).default("unsubscribed"),
    source: model.text().nullable(),
  })
  .indexes([{ on: ["email"], unique: true }])

export default EmailSuppression
