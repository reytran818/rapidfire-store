/** What a payment provider id stands for. Text checks only: no icon and no payment kit comes along with them. */

// This only checks if it is native stripe or medusa payments for card payments, it ignores the other stripe-based providers
export const isStripeLike = (providerId?: string | null) =>
  !!providerId?.startsWith("pp_stripe_") || !!providerId?.startsWith("pp_medusa-")

/**
 * Main Store on a sub-store: the main store takes the payment (lib/data/main-store.ts). This store's backend has no provider of that
 * id, the checkout offers it when the store is joined.
 */
export const MAIN_STORE = "pp_octopay_forward"

/** Main Store in every form: its ids start with an old name of the product. */
export const isOctoPayProvider = (providerId?: string | null) => !!providerId?.startsWith("pp_octopay")

/** Cash App provider ids look like pp_cashapp_default. */
export const isCashAppProvider = (providerId?: string | null) => !!providerId?.startsWith("pp_cashapp")

export const isCrypto = (providerId?: string | null) => !!providerId?.startsWith("pp_crypto")

/** Medusa's test provider. */
export const isManual = (providerId?: string | null) => !!providerId?.startsWith("pp_system_default")

/**
 * True when the order comes first and nothing is left to do in checkout: Cash App is paid from the order page, the test
 * provider pays nothing. Every other method (card page, crypto transfer) goes on to its own payment step before the order.
 */
export const isOrderedFirst = (providerId?: string | null) => isCashAppProvider(providerId) || isManual(providerId)
