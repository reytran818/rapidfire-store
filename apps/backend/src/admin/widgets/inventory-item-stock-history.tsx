import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { DetailWidgetProps } from "@medusajs/framework/types"
import { StockHistoryPanel } from "../components/inventory/stock-history-panel"

// The movement ledger for one inventory item, on its page under Inventory.
const InventoryItemStockHistoryWidget = ({ data: item }: DetailWidgetProps<{ id: string }>) => (
  <StockHistoryPanel inventoryItemId={item.id} />
)

export const config = defineWidgetConfig({ zone: "inventory_item.details.after" })

export default InventoryItemStockHistoryWidget
