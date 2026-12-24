import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminOrder, DetailWidgetProps } from "@medusajs/framework/types"
import { StaffNotesPanel } from "../lib/staff-notes-panel"

// Staff-only notes and flags on every order page (never shown to customers; own table, not order metadata).
const OrderStaffNotesWidget = ({ data: order }: DetailWidgetProps<AdminOrder>) => (
  <StaffNotesPanel
    targetType="order"
    targetId={order.id}
    currency={order.currency_code}
    title="Staff notes"
    flags={[{ flag: "tester", label: "Test order", hint: "Left out of forecasts and sales statistics." }]}
    allowFollowUp={order.status === "canceled"}
  />
)

export const config = defineWidgetConfig({
  zone: "order.details.side.after",
})

export default OrderStaffNotesWidget
