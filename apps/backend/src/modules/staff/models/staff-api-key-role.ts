import { model } from "@medusajs/framework/utils"

// Separate from user assignments: a key never becomes a live owner or inherits its creator's role.
const StaffApiKeyRole = model.define("staff_api_key_role", {
  id: model.id({ prefix: "stfkeyrole" }).primaryKey(),
  api_key_id: model.text(),
  role: model.text(),
  assigned_by: model.text(),
}).indexes([{ on: ["api_key_id"], unique: true }])

export default StaffApiKeyRole
