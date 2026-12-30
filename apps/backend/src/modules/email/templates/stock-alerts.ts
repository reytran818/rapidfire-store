import { type Block, type Brand, type RenderedEmail, renderDocument } from "./layout"
import type { BackInStockData, ReorderReminderData, StockAlertConfirmData } from "./types"

// Back-in-stock and reorder mail. Copy rules (docs/product-marketing-context.md): facts only, no effect, potency or
// health words, no urgency or deal language, no promise about how many are left. Availability is confirmed at checkout.

export const STOCK_ALERT_CONFIRM_TEMPLATE = "stock-alert-confirm"
export const BACK_IN_STOCK_TEMPLATE = "back-in-stock"
export const REORDER_REMINDER_TEMPLATE = "reorder-reminder"

const hi = (firstName: string | null) => (firstName ? `Hi ${firstName},` : "Hi,")
const itemLabel = (product: string, size: string | null) => (size ? `${product}, ${size}` : product)

/** Guest request: nothing is watched until this link is used. */
export function renderStockAlertConfirm(data: StockAlertConfirmData, brand: Brand): RenderedEmail {
  const label = itemLabel(data.productTitle, data.sizeLabel)
  const blocks: Block[] = [
    {
      type: "p",
      text: `${hi(data.firstName)}\nConfirm this address to get one email when ${label} is back in stock.`,
    },
    { type: "button", label: "Confirm and watch this item", url: data.confirmUrl },
    {
      type: "notice",
      title: "Not you?",
      lines: [
        "Ignore this email and nothing is watched.",
        `The link works for ${data.expiresInDays} days.`,
      ],
    },
    { type: "link", label: "If the button does not work, copy this link into your browser:", url: data.confirmUrl },
  ]
  return renderDocument(
    {
      subject: "Confirm your back-in-stock request",
      preheader: "Confirm to get one email when it is back.",
      heading: "Confirm your request",
      hero: { section: "Stock alert", art: "letter", lines: ["Confirm your", "request."] },
      blocks,
      marketing: data.marketing,
    },
    brand
  )
}

/** The single back-in-stock email for a request. The request is closed after it. */
export function renderBackInStock(data: BackInStockData, brand: Brand): RenderedEmail {
  const label = itemLabel(data.productTitle, data.sizeLabel)
  const blocks: Block[] = [
    {
      type: "p",
      text: `${hi(data.firstName)}\n${label} is back in stock. You asked us to tell you when it was. This is the one email for that request.`,
    },
    { type: "button", label: "View product", url: data.productUrl },
    {
      type: "p",
      muted: true,
      text: "Availability and price are confirmed at checkout. Shipping and any applicable taxes are shown there too.",
    },
    { type: "link", label: "If the button does not work, copy this link into your browser:", url: data.productUrl },
  ]
  return renderDocument(
    {
      subject: "An item you asked about is back in stock",
      preheader: "Here is the stock update you requested.",
      heading: "Back in stock",
      hero: { section: "Stock alert", art: "cart", lines: ["Back in", "stock."] },
      blocks,
      marketing: data.marketing,
    },
    brand
  )
}

/** Reminder: a fact (the last order date), the product page and a plain link to the orders page. A link never changes the bag. A one-tap reorder link is not built: a signed link that edits a bag would be a cart-mutating bearer link, so it stays unbuilt until the owner chooses between a signed-in deep link that reorders and this orders-page link; the orders page offers Reorder to a signed-in shopper. No estimate is stated as a promise. */
export function renderReorderReminder(data: ReorderReminderData, brand: Brand): RenderedEmail {
  const last = data.lastOrderedOn ? ` You last ordered it on ${data.lastOrderedOn}.` : ""
  const blocks: Block[] = [
    {
      type: "p",
      text: `${hi(data.firstName)}\nRunning low on ${data.productTitle}?${last} It is in stock now if you want to order it again.`,
    },
    { type: "button", label: "View product", url: data.productUrl },
    { type: "link", label: "Or look at your past orders:", url: data.ordersUrl },
    { type: "link", label: "If the button does not work, copy this link into your browser:", url: data.productUrl },
  ]
  return renderDocument(
    {
      subject: "Your Rapid Fire reorder reminder",
      preheader: "It is in stock now.",
      heading: "Running low?",
      hero: { section: "Reminder", art: "cart", lines: ["Running", "low?"] },
      blocks,
      marketing: data.marketing,
    },
    brand
  )
}
