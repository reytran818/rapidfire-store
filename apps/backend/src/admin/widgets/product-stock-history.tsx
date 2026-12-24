import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminProduct, DetailWidgetProps } from "@medusajs/framework/types"
import { StockHistoryPanel } from "../components/inventory/stock-history-panel"

// Stock now, alert level and the latest stock changes for this product.
const ProductStockHistoryWidget = ({ data: product }: DetailWidgetProps<AdminProduct>) => (
  <StockHistoryPanel productId={product.id} />
)

export const config = defineWidgetConfig({ zone: "product.details.after" })

export default ProductStockHistoryWidget
