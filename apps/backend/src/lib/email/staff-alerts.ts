import {
  renderTemplate,
  STAFF_ACTION_TEMPLATE,
  type StaffActionData,
} from "../../modules/email/templates"
import { type EmailRuntimeConfig, loadEmailRuntimeConfig } from "./config"
import { recipientsFor } from "./recipients"
import { adminOrderUrl } from "./links"
import { digest, type ResolverContainer, sendEmail } from "./send"
import { countRecentEmails, HOUR_MS, THROTTLES } from "./throttle"

export const STAFF_ACTION_EVENT = "crypto-payment.staff-action-required"

/**
 * resource_type on the notification rows of the shared-pool stock alerts, so they can be found and counted. Each kind has
 * its own, so the hourly cap on "paid cart not placed" never counts the (uncapped) oversold-order alerts.
 */
export const POOL_STOCK_RESOURCE = "pool_stock"
export const POOL_STOCK_CART_RESOURCE = "pool_stock_cart"
export const UNAVAILABLE_PRODUCT_CART_RESOURCE = "unavailable_product_cart"
const RESOURCE_OF_KIND: Record<string, string> = {
  order_pool_oversold: POOL_STOCK_RESOURCE,
  paid_cart_stock_not_placed: POOL_STOCK_CART_RESOURCE,
  paid_cart_unavailable_product: UNAVAILABLE_PRODUCT_CART_RESOURCE,
}

/** Kinds anyone can provoke through a pp_octopay session on a cart: a per-recipient hourly cap, counted on their own resource type. */
const CAPPED_KINDS: Partial<Record<StaffActionData["kind"], { resourceType: string; limit: number }>> = {
  paid_cart_stock_not_placed: { resourceType: POOL_STOCK_CART_RESOURCE, limit: THROTTLES.paidCartNotPlacedPerRecipient },
  paid_cart_unavailable_product: { resourceType: UNAVAILABLE_PRODUCT_CART_RESOURCE, limit: THROTTLES.paidCartUnavailableProductPerRecipient },
}

export type StaffActionEventData = {
  kind?: StaffActionData["kind"]
  payment_session_id?: string | null
  cart_id?: string | null
  order_id?: string | null
  reason?: string | null
}

const TITLES: Record<StaffActionData["kind"], string> = {
  paid_crypto_needs_action: "PAID CRYPTO ORDER NEEDS STAFF ACTION",
  paid_order_canceled_payment: "PAID CRYPTO ORDER NEEDS STAFF ACTION",
  orphaned_crypto_payment: "SUBMITTED CRYPTO PAYMENT ORPHANED",
  expired_crypto_payment: "SUBMITTED CRYPTO PAYMENT EXPIRED UNCONFIRMED",
  crypto_capture_failed: "VERIFIED CRYPTO PAYMENT CAPTURE FAILED",
  order_pool_oversold: "A STOCK POOL THIS ORDER DRAWS ON IS BELOW ZERO",
  paid_cart_stock_not_placed: "PAID CART NOT PLACED: A LINE IS OVER STOCK",
  paid_cart_unavailable_product: "PAID CART HOLDS AN UNAVAILABLE PRODUCT",
}

/** One alert email per STAFF_ALERT_EMAILS recipient. Never throws. */
export async function notifyStaffAction(
  container: ResolverContainer,
  event: StaffActionEventData,
  config: EmailRuntimeConfig = loadEmailRuntimeConfig(),
  now: Date = new Date()
): Promise<number> {
  const kind = event.kind && event.kind in TITLES ? event.kind : "paid_crypto_needs_action"
  const subjectId =
    kind === "order_pool_oversold"
      ? (event.order_id ?? event.cart_id ?? "unknown")
      : (event.payment_session_id ?? event.cart_id ?? event.order_id ?? "unknown")
  const rendered = renderTemplate(
    {
      template: STAFF_ACTION_TEMPLATE,
      data: {
        title: TITLES[kind],
        kind,
        paymentSessionId: event.payment_session_id ?? null,
        cartId: event.cart_id ?? null,
        orderId: event.order_id ?? null,
        reason: (event.reason ?? "No reason recorded").replace(/[\r\n]+/g, " "),
        detectedAt: now.toISOString(),
        adminUrl: event.order_id ? adminOrderUrl(config, event.order_id) : null,
      },
    },
    { storefrontUrl: config.storefrontUrl, complianceFooter: config.complianceFooter, supportEmail: config.supportEmail }
  )

  let sent = 0
  for (const recipient of recipientsFor(config, "action_needed")) {
    // "Paid cart not placed" can be provoked by anyone who can put a pp_octopay session on a cart (the store routes behind it have no
    // rate limit of their own), so each recipient gets at most a few of them an hour; the rest stay in the log.
    const cap = CAPPED_KINDS[kind]
    if (
      cap &&
      (await countRecentEmails(container, {
        to: recipient,
        templates: [STAFF_ACTION_TEMPLATE],
        resourceType: cap.resourceType,
        sinceMs: now.getTime() - HOUR_MS,
        cap: cap.limit,
      })) >= cap.limit
    ) {
      continue
    }
    const result = await sendEmail(
      container,
      {
        to: recipient,
        template: STAFF_ACTION_TEMPLATE,
        rendered,
        idempotencyKey: `${STAFF_ACTION_TEMPLATE}:${kind}:${subjectId}:${digest(recipient, 10)}`,
        trigger: STAFF_ACTION_EVENT,
        resource: { type: RESOURCE_OF_KIND[kind] ?? "crypto_payment", id: subjectId },
      },
      config
    )
    if (result.status === "sent") {
      sent++
    }
  }
  return sent
}
