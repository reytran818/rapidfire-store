import { model } from "@medusajs/framework/utils"

// A quote staff chose to show on the home page. Written or copied from an approved review by staff; nothing here is
// automatic. `author_name` is first name + last initial at most. A testimonial can only be published when staff
// confirm the customer agreed to it being shown (`consent_confirmed`), and its text passes the same compliance screen
// as reviews (lib/reviews/compliance.ts).
const Testimonial = model
  .define("testimonial", {
    id: model.id({ prefix: "testi" }).primaryKey(),
    quote: model.text(),
    author_name: model.text(),
    source_review_id: model.text().nullable(),
    consent_confirmed: model.boolean().default(false),
    published: model.boolean().default(false),
    sort_order: model.number().default(0),
  })
  .indexes([{ on: ["published", "sort_order"] }])

export default Testimonial
