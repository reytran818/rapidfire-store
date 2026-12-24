import { model } from "@medusajs/framework/utils"

// Staff-only flags: customer `wholesale` and `tester`, order `tester` and `rep_follow_up` (a cancelled order that
// needs a person to contact the customer; `resolved_at` closes it). One row per (target, flag).
const StaffFlag = model
  .define("staff_flag", {
    id: model.id({ prefix: "stfflag" }).primaryKey(),
    target_type: model.enum(["order", "customer"]),
    target_id: model.text(),
    flag: model.enum(["wholesale", "tester", "rep_follow_up"]),
    set_by: model.text().nullable(),
    reason: model.text().nullable(),
    resolved_at: model.dateTime().nullable(),
    resolved_by: model.text().nullable(),
  })
  .indexes([
    { on: ["target_type", "target_id", "flag"], unique: true },
    { on: ["flag", "resolved_at"] },
  ])

export default StaffFlag
