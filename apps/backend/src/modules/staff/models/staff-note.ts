import { model } from "@medusajs/framework/utils"

// STAFF-ONLY internal note on an order or a customer. This table is the only place such notes live: order and
// customer `metadata` is readable by the customer through the store API (CLAUDE.md rule 4), and this module has
// no module link to either, so no store query can reach it. Append-only by convention: there is no edit or
// delete route (add a correcting note instead).
const StaffNote = model
  .define("staff_note", {
    id: model.id({ prefix: "stfnote" }).primaryKey(),
    target_type: model.enum(["order", "customer"]),
    target_id: model.text(),
    body: model.text(),
    author_id: model.text().nullable(),
    // manual (typed by staff) | bulk (added from the bulk order tool) | system
    kind: model.text().default("manual"),
  })
  .indexes([{ on: ["target_type", "target_id", "created_at"] }])

export default StaffNote
