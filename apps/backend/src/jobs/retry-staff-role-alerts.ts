import type { MedusaContainer } from "@medusajs/framework/types"
import { retryStaffRoleAlerts } from "../lib/staff/role-change"

export default async function retryStaffRoleGrantAlerts(container: MedusaContainer) {
  await retryStaffRoleAlerts(container)
}

export const config = {
  name: "retry-staff-role-alerts",
  schedule: "* * * * *",
}
