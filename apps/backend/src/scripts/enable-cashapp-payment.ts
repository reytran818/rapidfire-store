/**
 * Enables the Cash App payment provider (pp_cashapp_default) on the US region,
 * keeping every other provider the region already has. Like
 * enable-crypto-payment.ts it also removes the always-authorizing system
 * provider unless ALLOW_TEST_PAYMENT_PROVIDER=true (and NODE_ENV is not
 * production). Touches payment providers only, never shipping prices.
 *
 *   CASHAPP_CASHTAG=YourCashtag npx medusa exec ./src/scripts/enable-cashapp-payment.ts
 *
 * Refuses to enable the provider while CASHAPP_CASHTAG is unset or invalid
 * (customers would be offered a method that cannot take their order).
 * Idempotent: running it again changes nothing.
 */
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import type { ExecArgs } from "@medusajs/framework/types"
import { syncRegionPaymentProviders } from "../lib/payment-providers"
import { loadCashAppConfig } from "../modules/cashapp-payment/lib/config"
import { CASHAPP_PROVIDER_ID } from "../modules/cashapp-payment/lib/session"

export default async function enableCashAppPayment({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)

  const config = loadCashAppConfig(process.env)
  if (!config.cashtag) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "CASHAPP_CASHTAG is not set to a valid cashtag; not enabling Cash App on the region."
    )
  }
  for (const problem of config.problems) {
    logger.warn(`[cashapp-payment] ${problem}`)
  }

  const result = await syncRegionPaymentProviders(container, {
    ensure: [CASHAPP_PROVIDER_ID],
  })
  if (result.missing.includes(CASHAPP_PROVIDER_ID)) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      `Payment provider ${CASHAPP_PROVIDER_ID} is not registered. Check the payment module block in medusa-config.ts and restart the backend.`
    )
  }
  logger.info(
    result.changed
      ? `Region ${result.regionName} payment providers: ${result.before.join(", ") || "(none)"} -> ${result.after.join(", ")}`
      : `Region ${result.regionName} payment providers are up to date: ${result.after.join(", ")}`
  )
  logger.info(
    `Cash App: payments go to $${config.cashtag}; unpaid orders auto-cancel after ${config.autoCancelHours} h (+${config.reportedGraceHours} h when the customer reported paying).`
  )
}
