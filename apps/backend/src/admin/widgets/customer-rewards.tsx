import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminCustomer, DetailWidgetProps } from "@medusajs/framework/types"
import { RewardsPanel } from "../lib/rewards-panel"

// Rewards balance, ledger and manual adjustment on every customer page.
const CustomerRewardsWidget = ({ data: customer }: DetailWidgetProps<AdminCustomer>) => (
  <RewardsPanel customerId={customer.id} title="Rewards" />
)

export const config = defineWidgetConfig({
  zone: "customer.details.after",
})

export default CustomerRewardsWidget
