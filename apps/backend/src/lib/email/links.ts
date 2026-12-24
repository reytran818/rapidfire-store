import type { EmailRuntimeConfig } from "./config"

type LinkConfig = Pick<EmailRuntimeConfig, "storefrontUrl" | "backendUrl">

/**
 * Where the emailed reset / claim link goes. Customers land on the storefront page
 * built by the checkout-account lane; staff land on the Medusa admin.
 */
export function buildResetUrl(
  config: LinkConfig,
  args: { token: string; email: string; actor: "customer" | "user" }
): string {
  const query = `token=${encodeURIComponent(args.token)}&email=${encodeURIComponent(args.email)}`
  return args.actor === "customer"
    ? `${config.storefrontUrl}/us/account/reset-password?${query}`
    : `${config.backendUrl}/app/reset-password?${query}`
}

export function customerOrderUrl(config: LinkConfig, orderId: string): string {
  return `${config.storefrontUrl}/us/account/orders/details/${encodeURIComponent(orderId)}`
}

export function adminOrderUrl(config: LinkConfig, orderId: string): string {
  return `${config.backendUrl}/app/orders/${encodeURIComponent(orderId)}`
}

// Lifecycle links. The token is the only thing in the query string: no address, name or cart contents.
// The storefront (not the backend) hosts them so a mail client's one-click POST needs no API key.

/** Page with a single "Unsubscribe" button (a GET never unsubscribes: link scanners open every link). */
export function unsubscribePageUrl(config: LinkConfig, token: string): string {
  return `${config.storefrontUrl}/us/unsubscribe?t=${encodeURIComponent(token)}`
}

/** RFC 8058 endpoint: a POST unsubscribes at once. */
export function unsubscribeOneClickUrl(config: LinkConfig, token: string): string {
  return `${config.storefrontUrl}/api/email/unsubscribe?t=${encodeURIComponent(token)}`
}

export function emailPreferencesUrl(config: LinkConfig): string {
  return `${config.storefrontUrl}/us/account/email-preferences`
}

export function confirmSubscriptionUrl(config: LinkConfig, token: string): string {
  return `${config.storefrontUrl}/us/email/confirm?t=${encodeURIComponent(token)}`
}

/** Confirms a guest's back-in-stock request (a storefront page with one button, so scanners cannot confirm). */
export function stockAlertConfirmUrl(config: LinkConfig, token: string): string {
  return `${config.storefrontUrl}/us/stock-alerts/confirm?t=${encodeURIComponent(token)}`
}

export function cartRecoveryUrl(config: LinkConfig, token: string): string {
  return `${config.storefrontUrl}/us/cart/recover?t=${encodeURIComponent(token)}`
}
