import { type Block, type Brand, type RenderedEmail, renderDocument } from "./layout"
import { supportLine } from "./order-confirmation"
import { orderSummaryBlocks, paymentBlocks } from "./order-parts"
import type { CashAppReminderData, OrderDeliveredData, OrderRefundedData } from "./types"

// Order status emails added for EM5: delivered, refund issued, Cash App payment reminder.
// Transactional: one purpose each, no marketing, no promises the system cannot back.

export const ORDER_DELIVERED_TEMPLATE = "order-delivered"
export const ORDER_REFUNDED_TEMPLATE = "order-refunded"
export const CASHAPP_REMINDER_TEMPLATE = "cashapp-payment-reminder"

export function renderOrderDelivered(data: OrderDeliveredData, brand: Brand): RenderedEmail {
  const { order } = data
  const blocks: Block[] = [
    {
      type: "p",
      text:
        `${order.firstName ? `${order.firstName}, order` : "Order"} #${order.displayId} was marked delivered` +
        (data.deliveredOn ? ` on ${data.deliveredOn}.` : "."),
    },
    {
      type: "list",
      title: "In this order",
      items: order.items.map((i) => `${i.quantity} x ${i.title}${i.variant ? ` (${i.variant})` : ""}`),
    },
  ]
  if (order.viewUrl) {
    blocks.push({ type: "button", label: "View your order", url: order.viewUrl })
  }
  blocks.push({
    type: "p",
    muted: true,
    text: `Something not right with this order? Contact us and quote order #${order.displayId}.`,
  })
  blocks.push({ type: "p", muted: true, text: supportLine(brand) })
  return renderDocument(
    {
      subject: `Order #${order.displayId} was delivered`,
      preheader: `Order #${order.displayId} is marked delivered.`,
      heading: "Your order was delivered",
      blocks,
    },
    brand
  )
}

export function renderOrderRefunded(data: OrderRefundedData, brand: Brand): RenderedEmail {
  const { order } = data
  const rows: Array<[string, string]> = [
    ["Order", `#${order.displayId}`],
    ["Refund", data.amount],
  ]
  if (data.methodLabel) {
    rows.push(["Paid with", data.methodLabel])
  }
  const blocks: Block[] = [
    {
      type: "p",
      text:
        `${order.firstName ? `${order.firstName}, we` : "We"} issued ${data.full ? "a full" : "a partial"} refund ` +
        `of ${data.amount} on order #${order.displayId}.`,
    },
    { type: "rows", title: "Refund", rows },
    {
      type: "p",
      text: data.manualPayout
        ? "Refunds for this payment method are sent by our team by hand. We will contact you if we need anything from you."
        : "The refund is sent back to the payment method you used. How long it takes to show up depends on your bank or card issuer.",
    },
  ]
  if (order.viewUrl) {
    blocks.push({ type: "button", label: "View your order", url: order.viewUrl })
  }
  blocks.push({ type: "p", muted: true, text: supportLine(brand) })
  return renderDocument(
    {
      subject: `Refund issued for order #${order.displayId}`,
      preheader: `A refund of ${data.amount} was issued for order #${order.displayId}.`,
      heading: "Refund issued",
      blocks,
    },
    brand
  )
}

/** Sent once, ahead of the auto-cancel of an unpaid Cash App order. */
export function renderCashAppReminder(data: CashAppReminderData, brand: Brand): RenderedEmail {
  const { order } = data
  const blocks: Block[] = [
    {
      type: "p",
      text:
        `${order.firstName ? `${order.firstName}, we` : "We"} have not received payment for order #${order.displayId} yet. ` +
        `Unpaid orders are cancelled on ${data.cancelsAt} Pacific time, and the items go back to the shelf.`,
    },
    ...orderSummaryBlocks(order),
    ...paymentBlocks(order),
    {
      type: "p",
      muted: true,
      text:
        "Already paid? Our team matches Cash App payments by hand, so it can take some time to show. " +
        "You do not need to pay twice. Contact us and quote your order number or the note you used.",
    },
  ]
  if (order.viewUrl) {
    blocks.push({ type: "link", label: "Order details:", url: order.viewUrl })
  }
  blocks.push({ type: "p", muted: true, text: supportLine(brand) })
  return renderDocument(
    {
      subject: `Reminder: payment for order #${order.displayId}`,
      preheader: `Order #${order.displayId} is cancelled on ${data.cancelsAt} if unpaid.`,
      heading: "Your order is waiting on payment",
      blocks,
    },
    brand
  )
}
