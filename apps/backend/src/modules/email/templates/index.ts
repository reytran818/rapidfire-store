import { renderAccountLink, CLAIM_TEMPLATE, PASSWORD_RESET_TEMPLATE } from "./account-link"
import { BRAND, type Brand, type RenderedEmail } from "./layout"
import { copyFor } from "../../../lib/shop-settings/email-copy"
import {
  ABANDONED_CART_1_TEMPLATE,
  ABANDONED_CART_2_TEMPLATE,
  MARKETING_CONFIRM_TEMPLATE,
  renderAbandonedCart,
  renderMarketingConfirm,
  renderStoreNews,
  renderVerifyEmail,
  STORE_NEWS_TEMPLATE,
  renderWelcome,
  VERIFY_EMAIL_TEMPLATE,
  WELCOME_TEMPLATE,
} from "./lifecycle"
import { ORDER_CANCELLED_TEMPLATE, renderOrderCancelled } from "./order-cancelled"
import { ORDER_CONFIRMATION_TEMPLATE, renderOrderConfirmation } from "./order-confirmation"
import { ORDER_SHIPPED_TEMPLATE, renderOrderShipped } from "./order-shipped"
import {
  CASHAPP_REMINDER_TEMPLATE,
  ORDER_DELIVERED_TEMPLATE,
  ORDER_REFUNDED_TEMPLATE,
  renderCashAppReminder,
  renderOrderDelivered,
  renderOrderRefunded,
} from "./order-status"
import { PAYMENT_RECEIVED_TEMPLATE, renderPaymentReceived } from "./payment-received"
import {
  BACK_IN_STOCK_TEMPLATE,
  REORDER_REMINDER_TEMPLATE,
  renderBackInStock,
  renderReorderReminder,
  renderStockAlertConfirm,
  STOCK_ALERT_CONFIRM_TEMPLATE,
} from "./stock-alerts"
import {
  renderStaffAction,
  renderStaffAlertDigest,
  renderStaffNewOrder,
  STAFF_ACTION_TEMPLATE,
  STAFF_ALERT_DIGEST_TEMPLATE,
  STAFF_NEW_ORDER_TEMPLATE,
} from "./staff"
import { renderStaffInvite, STAFF_INVITE_TEMPLATE } from "./staff-invite"
import type {
  AbandonedCartData,
  AccountLinkData,
  BackInStockData,
  ReorderReminderData,
  StockAlertConfirmData,
  CashAppReminderData,
  MarketingConfirmData,
  OrderDeliveredData,
  OrderRefundedData,
  OrderShippedData,
  OrderView,
  PaymentReceivedData,
  StoreNewsData,
  StaffActionData,
  StaffAlertDigestData,
  StaffInviteData,
  StaffNewOrderData,
  VerifyEmailData,
  WelcomeData,
} from "./types"

export * from "./layout"
export * from "./types"
export {
  CLAIM_TEMPLATE,
  PASSWORD_RESET_TEMPLATE,
  ORDER_CONFIRMATION_TEMPLATE,
  PAYMENT_RECEIVED_TEMPLATE,
  ORDER_SHIPPED_TEMPLATE,
  ORDER_CANCELLED_TEMPLATE,
  STAFF_NEW_ORDER_TEMPLATE,
  STAFF_ACTION_TEMPLATE,
  STAFF_ALERT_DIGEST_TEMPLATE,
  STAFF_INVITE_TEMPLATE,
  // lifecycle (lane E)
  MARKETING_CONFIRM_TEMPLATE,
  ABANDONED_CART_1_TEMPLATE,
  ABANDONED_CART_2_TEMPLATE,
  WELCOME_TEMPLATE,
  VERIFY_EMAIL_TEMPLATE,
  STORE_NEWS_TEMPLATE,
  ORDER_DELIVERED_TEMPLATE,
  ORDER_REFUNDED_TEMPLATE,
  CASHAPP_REMINDER_TEMPLATE,
  // back-in-stock and reorder (stock-alerts.ts)
  STOCK_ALERT_CONFIRM_TEMPLATE,
  BACK_IN_STOCK_TEMPLATE,
  REORDER_REMINDER_TEMPLATE,
}

export type TemplateInput =
  | { template: typeof CLAIM_TEMPLATE | typeof PASSWORD_RESET_TEMPLATE; data: AccountLinkData }
  | { template: typeof ORDER_CONFIRMATION_TEMPLATE; data: OrderView }
  | { template: typeof PAYMENT_RECEIVED_TEMPLATE; data: PaymentReceivedData }
  | { template: typeof ORDER_SHIPPED_TEMPLATE; data: OrderShippedData }
  | { template: typeof ORDER_CANCELLED_TEMPLATE; data: OrderView }
  | { template: typeof STAFF_NEW_ORDER_TEMPLATE; data: StaffNewOrderData }
  | { template: typeof STAFF_ACTION_TEMPLATE; data: StaffActionData }
  | { template: typeof STAFF_ALERT_DIGEST_TEMPLATE; data: StaffAlertDigestData }
  | { template: typeof STAFF_INVITE_TEMPLATE; data: StaffInviteData }
  | { template: typeof MARKETING_CONFIRM_TEMPLATE; data: MarketingConfirmData }
  | { template: typeof ABANDONED_CART_1_TEMPLATE | typeof ABANDONED_CART_2_TEMPLATE; data: AbandonedCartData }
  | { template: typeof WELCOME_TEMPLATE; data: WelcomeData }
  | { template: typeof VERIFY_EMAIL_TEMPLATE; data: VerifyEmailData }
  | { template: typeof STORE_NEWS_TEMPLATE; data: StoreNewsData }
  | { template: typeof ORDER_DELIVERED_TEMPLATE; data: OrderDeliveredData }
  | { template: typeof ORDER_REFUNDED_TEMPLATE; data: OrderRefundedData }
  | { template: typeof CASHAPP_REMINDER_TEMPLATE; data: CashAppReminderData }
  | { template: typeof STOCK_ALERT_CONFIRM_TEMPLATE; data: StockAlertConfirmData }
  | { template: typeof BACK_IN_STOCK_TEMPLATE; data: BackInStockData }
  | { template: typeof REORDER_REMINDER_TEMPLATE; data: ReorderReminderData }

/** Renders any template to subject + HTML + plain text. */
export function renderTemplate(input: TemplateInput, brand: Brand): RenderedEmail {
  return renderBy(input, withCopyFor(input, brand))
}

/** The wording staff chose for this template (lib/shop-settings/email-copy.ts), when there is any. */
function withCopyFor(input: TemplateInput, brand: Brand): Brand {
  const chosen = copyFor(input.template)
  if (!chosen) return brand
  const data = input.data as { displayId?: string; order?: { displayId?: string } }
  return {
    ...brand,
    copy: { ...chosen, values: { store_name: BRAND.name, order_number: data.order?.displayId ?? data.displayId ?? "" } },
  }
}

function renderBy(input: TemplateInput, brand: Brand): RenderedEmail {
  switch (input.template) {
    case CLAIM_TEMPLATE:
    case PASSWORD_RESET_TEMPLATE:
      return renderAccountLink(input.data, brand)
    case ORDER_CONFIRMATION_TEMPLATE:
      return renderOrderConfirmation(input.data, brand)
    case PAYMENT_RECEIVED_TEMPLATE:
      return renderPaymentReceived(input.data, brand)
    case ORDER_SHIPPED_TEMPLATE:
      return renderOrderShipped(input.data, brand)
    case ORDER_CANCELLED_TEMPLATE:
      return renderOrderCancelled(input.data, brand)
    case STAFF_NEW_ORDER_TEMPLATE:
      return renderStaffNewOrder(input.data, brand)
    case STAFF_ACTION_TEMPLATE:
      return renderStaffAction(input.data, brand)
    case STAFF_ALERT_DIGEST_TEMPLATE:
      return renderStaffAlertDigest(input.data, brand)
    case STAFF_INVITE_TEMPLATE:
      return renderStaffInvite(input.data, brand)
    case MARKETING_CONFIRM_TEMPLATE:
      return renderMarketingConfirm(input.data, brand)
    case ABANDONED_CART_1_TEMPLATE:
    case ABANDONED_CART_2_TEMPLATE:
      return renderAbandonedCart(input.data, brand)
    case WELCOME_TEMPLATE:
      return renderWelcome(input.data, brand)
    case VERIFY_EMAIL_TEMPLATE:
      return renderVerifyEmail(input.data, brand)
    case STORE_NEWS_TEMPLATE:
      return renderStoreNews(input.data, brand)
    case ORDER_DELIVERED_TEMPLATE:
      return renderOrderDelivered(input.data, brand)
    case ORDER_REFUNDED_TEMPLATE:
      return renderOrderRefunded(input.data, brand)
    case CASHAPP_REMINDER_TEMPLATE:
      return renderCashAppReminder(input.data, brand)
    case STOCK_ALERT_CONFIRM_TEMPLATE:
      return renderStockAlertConfirm(input.data, brand)
    case BACK_IN_STOCK_TEMPLATE:
      return renderBackInStock(input.data, brand)
    case REORDER_REMINDER_TEMPLATE:
      return renderReorderReminder(input.data, brand)
  }
}
