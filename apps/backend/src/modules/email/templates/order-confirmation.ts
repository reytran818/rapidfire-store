import { type Block, type Brand, type RenderedEmail, renderDocument } from "./layout"
import { deliveryBlocks, orderSummaryBlocks, paymentBlocks } from "./order-parts"
import type { OrderView } from "./types"

export const ORDER_CONFIRMATION_TEMPLATE = "order-confirmation"

export function supportLine(brand: Brand): string {
  return brand.supportEmail
    ? `Questions about your order? Contact us at ${brand.supportEmail}.`
    : "Questions about your order? Contact us through the store and quote your order number."
}

export function renderOrderConfirmation(order: OrderView, brand: Brand): RenderedEmail {
  const awaiting = !order.payment.paid && order.payment.instructions !== null
  const blocks: Block[] = [
    {
      type: "p",
      text:
        `${order.firstName ? `Thanks, ${order.firstName}.` : "Thanks."} We have your order.` +
        (awaiting ? " It is waiting on your payment. See how to pay below." : ""),
    },
    ...paymentBlocks(order),
  ]
  if (order.viewUrl) {
    const paying = blocks.some((block) => block.type === "button")
    blocks.push(paying
      ? { type: "link", label: "Order details:", url: order.viewUrl }
      : { type: "button", label: "View your order", url: order.viewUrl })
  }
  blocks.push(...orderSummaryBlocks(order), ...deliveryBlocks(order))
  blocks.push({ type: "p", muted: true, text: supportLine(brand) })

  return renderDocument(
    {
      subject: `Order #${order.displayId} confirmed`,
      preheader: awaiting ? "Your order is waiting on payment." : "We have your order and will start on it shortly.",
      heading: `Order #${order.displayId} confirmed`,
      hero: { art: "receipt", lines: ["Order", "confirmed."] },
      order: { number: order.displayId, stage: awaiting ? "Awaiting payment" : "Confirmed" },
      blocks,
    },
    brand
  )
}
