import { model } from "@medusajs/framework/utils"

// A verified-purchase product review. Nothing is public until a staff member approves it.
//   pending   written, waiting in the moderation queue (also where an approved review goes back after enough reports)
//   approved  public on the product page and counted in the rating
//   rejected  never public; kept so the customer cannot post the same product again
// Only a customer with a paid, not-canceled order containing the product can write one (lib/reviews/eligibility.ts),
// one review per customer per product. The public API shows rating, text and `display_name` (first name + last
// initial) and nothing else: customer_id, order_id and the screening result stay staff-only.
const Review = model
  .define("review", {
    id: model.id({ prefix: "rev" }).primaryKey(),
    product_id: model.text(),
    // Snapshot for the staff queue (the product may be renamed later).
    product_title: model.text().nullable(),
    product_handle: model.text().nullable(),
    customer_id: model.text(),
    order_id: model.text(),
    rating: model.number(),
    title: model.text().nullable(),
    body: model.text(),
    // What the customer wrote, kept when staff edit the text before approving.
    original_body: model.text().nullable(),
    original_title: model.text().nullable(),
    display_name: model.text(),
    status: model.enum(["pending", "approved", "rejected"]).default("pending"),
    // Result of the automatic compliance screening: { flagged, blocked, violations: [{rule, severity, match, message}] }
    screening: model.json().nullable(),
    staff_note: model.text().nullable(),
    moderated_by: model.text().nullable(),
    moderated_at: model.dateTime().nullable(),
    report_count: model.number().default(0),
  })
  .indexes([
    { on: ["product_id", "status"] },
    { on: ["status", "created_at"] },
    // One review per customer per product (a rejected one still counts).
    { on: ["product_id", "customer_id"], unique: true },
    { on: ["customer_id"] },
  ])

export default Review
