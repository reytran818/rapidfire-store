import { type Block, type Brand, type RenderedEmail, renderDocument } from "./layout"
import type { StaffActionData, StaffAlertDigestData, StaffNewOrderData } from "./types"

export const STAFF_NEW_ORDER_TEMPLATE = "staff-new-order"
export const STAFF_ACTION_TEMPLATE = "staff-action-required"
export const STAFF_ALERT_DIGEST_TEMPLATE = "staff-alert-digest"

// The closing paragraph. Crypto kinds point at the block explorer; the stock kinds say what is true for them.
const ACTION_CLOSING: Partial<Record<StaffActionData["kind"], string>> = {
  order_pool_oversold:
    "Count the stock, then restock or decide what to do with the order. The order's Staff notes carry the same record. Do not ignore this message.",
  paid_cart_stock_not_placed:
    "Find the payment (the crypto, Cash App or card page) and either restock so the completion can finish, or refund by hand. Do not ignore this message.",
  paid_cart_unavailable_product:
    "Open the order (or the cart's payment) and decide whether to fulfil it or refund by hand. The customer has paid for a product that is no longer for sale. Do not ignore this message.",
}
const DEFAULT_ACTION_CLOSING = "Check the transaction on the block explorer, then complete or refund the order by hand. Do not ignore this message."

const ACTION_INTRO: Record<StaffActionData["kind"], string> = {
  paid_crypto_needs_action:
    "A crypto payment was verified on the network but the order could not be completed automatically. The customer has paid and is waiting.",
  paid_order_canceled_payment:
    "An order was placed for a customer who paid in crypto, but its payment was canceled in Medusa when an earlier checkout attempt failed. The payment cannot be captured; record it by hand. Do not treat the order as unpaid.",
  orphaned_crypto_payment: "A crypto payment arrived that does not belong to an open order.",
  expired_crypto_payment:
    "A customer submitted a crypto transaction that was still not on the network 3 hours later. Automatic checks have stopped.",
  crypto_capture_failed:
    "A crypto transfer was verified on-chain, but Medusa could not capture its payment, so the order still shows as unpaid and cannot be fulfilled. The capture is retried automatically every 2 minutes. If this alert keeps coming, open the order and check its payment.",
  order_pool_oversold:
    "A stock pool that an order draws on is below zero available, so the shop has promised more than it holds. The order exists; its payment state is on the order page.",
  paid_cart_stock_not_placed:
    "A customer has paid, or a payment is held, for a cart with a line larger than the stock as read just before reservation. Medusa refuses to reserve such a line, so the order was most likely NOT placed and the customer is waiting. If an order for this cart already exists in the admin, ignore this message.",
  paid_cart_unavailable_product:
    "A customer has paid, or a payment is held, for a cart that contains a product staff have since unpublished or taken out of the sales channel. The order was placed as paid; nothing was refused.",
}

/**
 * Sent once per hour instead of further new-order alerts for unpaid Cash App
 * orders when they arrive faster than the hourly limit, so staff get one line
 * instead of a flood. Paid orders are always alerted individually.
 */
export function renderStaffAlertDigest(data: StaffAlertDigestData, brand: Brand): RenderedEmail {
  const line =
    `${data.sentInWindow} new-order alerts went out in the last ${data.windowMinutes} minutes ` +
    `(limit ${data.limit}). Further alerts for unpaid Cash App orders are paused until the hour has passed; ` +
    "paid orders are still alerted one by one."
  return renderDocument(
    {
      subject: `New-order alerts paused: more than ${data.limit} in ${data.windowMinutes} minutes`,
      preheader: line,
      heading: "New-order alerts paused",
      blocks: [
        { type: "p", text: line },
        {
          type: "p",
          text: "Check the Cash App payments page for unpaid orders. A sudden burst of unpaid orders can be abuse.",
        },
        { type: "button", label: "Open orders in admin", url: data.adminUrl },
      ],
    },
    brand
  )
}

export function renderStaffNewOrder(data: StaffNewOrderData, brand: Brand): RenderedEmail {
  const rows: Array<[string, string]> = [
    ["Order", `#${data.displayId}`],
    ["Total", data.total],
    ["Items", String(data.itemCount)],
    ["Payment", `${data.paymentLabel ?? "Unknown"} (${data.paid ? "paid" : "awaiting payment"})`],
  ]
  if (data.customerName) {
    rows.push(["Customer", data.customerName])
  }
  if (data.customerEmail) {
    rows.push(["Email", data.customerEmail])
  }
  if (data.shipTo) {
    rows.push(["Ship to", data.shipTo])
  }
  const blocks: Block[] = [
    { type: "rows", rows },
    { type: "button", label: "Open in admin", url: data.adminUrl },
  ]
  return renderDocument(
    {
      subject: `New order #${data.displayId} - ${data.total}${data.paid ? "" : " (awaiting payment)"}`,
      preheader: `${data.itemCount} item(s), ${data.total}.`,
      heading: `New order #${data.displayId}`,
      blocks,
    },
    brand
  )
}

export function renderStaffAction(data: StaffActionData, brand: Brand): RenderedEmail {
  const rows: Array<[string, string]> = [["Detected", data.detectedAt]]
  if (data.paymentSessionId) {
    rows.push(["Payment session", data.paymentSessionId])
  }
  if (data.cartId) {
    rows.push(["Cart", data.cartId])
  }
  if (data.orderId) {
    rows.push(["Order", data.orderId])
  }
  const blocks: Block[] = [
    { type: "p", text: ACTION_INTRO[data.kind] ?? ACTION_INTRO.orphaned_crypto_payment },
    { type: "rows", rows },
    { type: "notice", title: "Reason", lines: [data.reason.slice(0, 500)] },
    {
      type: "p",
      text: ACTION_CLOSING[data.kind] ?? DEFAULT_ACTION_CLOSING,
    },
  ]
  if (data.adminUrl) {
    blocks.push({ type: "button", label: "Open in admin", url: data.adminUrl })
  }
  return renderDocument(
    {
      subject: `ACTION NEEDED: ${data.title}`,
      preheader: data.title,
      heading: data.title,
      blocks,
    },
    brand
  )
}
