import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminCustomer, DetailWidgetProps } from "@medusajs/framework/types"
import { StaffNotesPanel } from "../lib/staff-notes-panel"

// Staff-only notes and flags on every customer page (never shown to the customer; own table, not customer metadata).
const CustomerStaffNotesWidget = ({ data: customer }: DetailWidgetProps<AdminCustomer>) => (
  <StaffNotesPanel
    targetType="customer"
    targetId={customer.id}
    title="Staff notes"
    flags={[
      { flag: "wholesale", label: "Wholesale customer", hint: "A label for staff. It changes no price." },
      { flag: "tester", label: "Tester / staff account", hint: "Their orders are left out of forecasts and sales statistics." },
    ]}
  />
)

export const config = defineWidgetConfig({
  zone: "customer.details.side.after",
})

export default CustomerStaffNotesWidget
