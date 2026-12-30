import { type Block, type Brand, type RenderedEmail, renderDocument } from "./layout"
import { orderSummaryBlocks } from "./order-parts"
import type { OrderView } from "./types"

export const ORDER_CANCELLED_TEMPLATE = "order-cancelled"

export function renderOrderCancelled(order: OrderView, brand: Brand): RenderedEmail {
  const contact = brand.supportEmail
    ? `If you have paid and have questions about a refund, contact us at ${brand.supportEmail} and quote order #${order.displayId}.`
    : `If you have paid and have questions about a refund, contact us through the store and quote order #${order.displayId}.`
  const blocks: Block[] = [
    {
      type: "p",
      text: `${order.firstName ? `${order.firstName}, order` : "Order"} #${order.displayId} has been cancelled.`,
    },
    { type: "p", text: contact },
    ...orderSummaryBlocks(order),
  ]
  return renderDocument(
    {
      subject: `Order #${order.displayId} was cancelled`,
      preheader: `Order #${order.displayId} has been cancelled.`,
      heading: "Order cancelled",
      hero: { lines: ["Order", "cancelled."] },
      order: { number: order.displayId, stage: "Cancelled" },
      blocks,
    },
    brand
  )
}
