/**
 * Applies the crypto launch switch: removes pp_crypto_default from every
 * region by default; adds it to the US region only with CRYPTO_PAYMENTS_ENABLED=true,
 * keeping every other provider the region already has. Unless
 * ALLOW_TEST_PAYMENT_PROVIDER=true is set (and NODE_ENV is not production) it
 * also removes the always-authorizing system provider, exactly like
 * src/scripts/setup-store.ts. Safe to run on every deploy: it touches payment
 * providers only, never shipping prices.
 *
 *   npx medusa exec ./src/scripts/enable-crypto-payment.ts
 *
 * Idempotent: running it again changes nothing.
 */
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import type { ExecArgs } from "@medusajs/framework/types"
import {
  CRYPTO_PAYMENT_PROVIDER_ID,
  syncRegionPaymentProviders,
} from "../lib/payment-providers"

export default async function enableCryptoPayment({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)

  const result = await syncRegionPaymentProviders(container, {
    ensure: [CRYPTO_PAYMENT_PROVIDER_ID],
  })
  if (result.missing.includes(CRYPTO_PAYMENT_PROVIDER_ID)) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      `Payment provider ${CRYPTO_PAYMENT_PROVIDER_ID} is not registered. Check the payment module block in medusa-config.ts and restart the backend.`
    )
  }
  logger.info(
    result.changed
      ? `Region ${result.regionName} payment providers: ${result.before.join(", ") || "(none)"} -> ${result.after.join(", ")}`
      : `Region ${result.regionName} payment providers are up to date: ${result.after.join(", ")}`
  )
}
