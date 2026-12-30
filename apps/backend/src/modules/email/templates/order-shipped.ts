import { type Block, type Brand, type RenderedEmail, renderDocument, safeUrl } from "./layout"
import { supportLine } from "./order-confirmation"
import { deliveryBlocks } from "./order-parts"
import type { OrderShippedData } from "./types"

export const ORDER_SHIPPED_TEMPLATE = "order-shipped"

export function renderOrderShipped(data: OrderShippedData, brand: Brand): RenderedEmail {
  const { order } = data
  const rows: Array<[string, string]> = [["Order", `#${order.displayId}`]]
  if (data.carrier) {
    rows.push(["Carrier", data.carrier])
  }
  if (data.trackingNumber) {
    rows.push(["Tracking number", data.trackingNumber])
  }
  const blocks: Block[] = [
    {
      type: "p",
      text: data.partial
        ? "Part of your order is on its way. The items in this package are listed below."
        : `${order.firstName ? `${order.firstName}, your` : "Your"} order is on its way.`,
    },
    { type: "rows", title: "Shipment", rows },
  ]
  const tracking = safeUrl(data.trackingUrl)
  if (tracking) {
    blocks.push({ type: "button", label: "Track your package", url: tracking })
  }
  blocks.push(
    {
      type: "list",
      title: "In this shipment",
      items: order.items.map((i) => `${i.quantity} x ${i.title}${i.variant ? ` (${i.variant})` : ""}`),
    },
    ...deliveryBlocks(order)
  )
  if (order.viewUrl) {
    blocks.push(tracking
      ? { type: "link", label: "Order details:", url: order.viewUrl }
      : { type: "button", label: "View your order", url: order.viewUrl })
  }
  blocks.push({ type: "p", muted: true, text: supportLine(brand) })
  return renderDocument(
    {
      subject: `${data.partial ? "Part of order" : "Order"} #${order.displayId} has shipped`,
      preheader: data.trackingNumber ? `Tracking number ${data.trackingNumber}.` : `${data.partial ? "Part of your" : "Your"} order is on its way.`,
      heading: data.partial ? "Part of your order has shipped" : "Your order has shipped",
      hero: { art: "parcel", lines: data.partial ? ["Part of your", "order shipped."] : ["On the", "way."] },
      order: { number: order.displayId, stage: data.partial ? "Part shipped" : "On the way" },
      blocks,
    },
    brand
  )
}
