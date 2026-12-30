import { type Block, type Brand, type RenderedEmail, renderDocument } from "./layout"
import { supportLine } from "./order-confirmation"
import { orderSummaryBlocks } from "./order-parts"
import type { PaymentReceivedData } from "./types"

export const PAYMENT_RECEIVED_TEMPLATE = "payment-received"

export function renderPaymentReceived(data: PaymentReceivedData, brand: Brand): RenderedEmail {
  const { order } = data
  const rows: Array<[string, string]> = [
    ["Amount", data.amount],
  ]
  if (data.methodLabel) {
    rows.push(["Method", data.methodLabel])
  }
  const blocks: Block[] = [
    {
      type: "p",
      text: `${order.firstName ? `${order.firstName}, we` : "We"} received your payment. We will email you again when your order ships.`,
    },
    { type: "rows", title: "Payment", rows },
  ]
  if (order.viewUrl) {
    blocks.push({ type: "button", label: "View your order", url: order.viewUrl })
  }
  blocks.push(...orderSummaryBlocks(order))
  blocks.push({ type: "p", muted: true, text: supportLine(brand) })
  return renderDocument(
    {
      subject: `Payment received for order #${order.displayId}`,
      preheader: `We received ${data.amount} for order #${order.displayId}.`,
      heading: "Payment received",
      hero: { art: "receipt", lines: ["Payment", "received."] },
      order: { number: order.displayId, stage: "Payment received" },
      blocks,
    },
    brand
  )
}
