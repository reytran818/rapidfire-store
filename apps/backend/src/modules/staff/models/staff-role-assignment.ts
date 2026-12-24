import { model } from "@medusajs/framework/utils"

// One role per admin user. A user with NO row keeps full access (no lockout while roles are being rolled out,
// see lib/staff/roles.ts). The role is a plain key checked by our own route gate; it is deliberately separate
// from Medusa's experimental RBAC module (DECISIONS.md "Staff roles").
const StaffRoleAssignment = model
  .define("staff_role_assignment", {
    id: model.id({ prefix: "stfrole" }).primaryKey(),
    user_id: model.text(),
    role: model.text(),
    assigned_by: model.text().nullable(),
  })
  .indexes([{ on: ["user_id"], unique: true }])

export default StaffRoleAssignment
