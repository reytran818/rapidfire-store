import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { loadCashAppConfig } from "../modules/cashapp-payment/lib/config"
import { getPaymentOptions, loadCryptoConfig } from "../modules/crypto-payment/lib/config"
import { isCryptoPaymentsEnabled } from "./crypto-payments"
import { isSystemPaymentProviderAllowed } from "./payment-providers"

type Provider = { id: string; is_enabled: boolean }

/** Only new choices. Never filter a cart, session or order with this list. */
export function checkoutProviders(providers: Provider[], env: Record<string, string | undefined> = process.env) {
  return providers.filter((provider) => {
    if (!provider?.is_enabled) return false
    switch (provider.id) {
      case "pp_crypto_default":
        return isCryptoPaymentsEnabled(env) && getPaymentOptions(loadCryptoConfig(env)).length > 0
      case "pp_cashapp_default":
        return !!loadCashAppConfig(env).cashtag
      case "pp_octopay_native":
        return env.OCTOPAY_SUBSTORE !== "true" && !!env.OCTOPAY_API_KEY?.trim()
      case "pp_system_default":
        return isSystemPaymentProviderAllowed(env)
      default:
        return false
    }
  })
}

export function checkoutProviderResponse(_req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  const json = res.json.bind(res)
  res.json = (body: { payment_providers?: Provider[] }) => {
    if (!Array.isArray(body?.payment_providers)) return json(body)
    const providers = checkoutProviders(body.payment_providers)
    return json({ ...body, payment_providers: providers, count: providers.length })
  }
  next()
}
