import { CreditCard, CurrencyDollar } from "@medusajs/icons"
import Bancontact from "@modules/common/icons/bancontact"
import Ideal from "@modules/common/icons/ideal"
import PayPal from "@modules/common/icons/paypal"
import React from "react"

/* Map of payment provider_id to their title and icon. Add in any payment providers you want to use. */
export const paymentInfoMap: Record<
  string,
  { title: string; icon: React.JSX.Element }
> = {
  pp_stripe_stripe: {
    title: "Credit card",
    icon: <CreditCard />,
  },
  "pp_medusa-payments_default": {
    title: "Credit card",
    icon: <CreditCard />,
  },
  "pp_stripe-ideal_stripe": {
    title: "iDeal",
    icon: <Ideal />,
  },
  "pp_stripe-bancontact_stripe": {
    title: "Bancontact",
    icon: <Bancontact />,
  },
  pp_paypal_paypal: {
    title: "PayPal",
    icon: <PayPal />,
  },
  pp_system_default: {
    title: "Test payment (development only)",
    icon: <CreditCard />,
  },
  // OctoSwitch hosted card checkout (@octopay/medusa)
  pp_octopay_native: {
    title: "Card (OctoSwitch)",
    icon: <CreditCard />,
  },
  // Crypto payment provider (crypto lane registers id "default" -> pp_crypto_default)
  pp_crypto_default: {
    title: "Crypto",
    icon: <CurrencyDollar />,
  },
  // Cash App (manual rail, built by the Cash App lane)
  pp_cashapp_default: {
    title: "Cash App",
    icon: <CurrencyDollar />,
  },
  // Add more payment providers here
}

// This only checks if it is native stripe or medusa payments for card payments, it ignores the other stripe-based providers
export const isStripeLike = (providerId?: string) => {
  return (
    providerId?.startsWith("pp_stripe_") || providerId?.startsWith("pp_medusa-")
  )
}

export { isOctoPayProvider } from "@octopay/medusa-storefront"

/** Cash App provider ids look like pp_cashapp_default. */
export const isCashAppProvider = (providerId?: string | null) =>
  !!providerId?.startsWith("pp_cashapp")

export const isCrypto = (providerId?: string | null) => {
  return !!providerId?.startsWith("pp_crypto")
}

/**
 * Providers that can be offered as a payment option at checkout.
 * - OctoSwitch native: only when enabled on the region (the caller passes the
 *   region's provider list, so a missing key simply hides it).
 * - Crypto: any pp_crypto_* provider enabled on the region.
 * - Medusa system default: development only, never in a production build, except a QA build made with
 *   NEXT_PUBLIC_TEST_CHECKOUT=true (the hosted client preview). Showing it is not a guard: the backend still
 *   refuses the provider unless ALLOW_TEST_PAYMENT_PROVIDER=true and NODE_ENV is not production.
 * Everything else the region enables (Stripe etc.) is kept as the starter had it,
 * except OctoSwitch's external-paid provider, which is not a buyer-facing option.
 */
export const isSelectablePaymentProvider = (providerId: string) => {
  if (isManual(providerId)) {
    return process.env.NODE_ENV !== "production" || process.env.NEXT_PUBLIC_TEST_CHECKOUT === "true"
  }
  if (providerId.startsWith("pp_octopay")) {
    return providerId === "pp_octopay_native"
  }
  return true
}

export const isManual = (providerId?: string) => {
  return providerId?.startsWith("pp_system_default")
}

/**
 * Whether paying continues after the order is reviewed (a card page, crypto transfer or Cash App instructions), which
 * the payment summary announces as "Another step will appear". The test provider pays nothing and no step follows,
 * so it must not say so.
 */
export const hasFollowUpPaymentStep = (providerId?: string | null) =>
  !!providerId && !isManual(providerId)
