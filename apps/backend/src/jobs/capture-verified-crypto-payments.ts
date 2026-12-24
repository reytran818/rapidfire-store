import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { sweepCryptoCaptures } from "../modules/crypto-payment/lib/capture-container"

// Captures verified crypto payments that the order.placed subscriber has not
// captured (a failed capture, a missed event, a restart). Only payments created in
// the last 7 days: older ones are backfilled on purpose by
// `src/scripts/capture-verified-crypto-payments.ts` (dry run first). Every 2 minutes;
// each payment is captured under its own lock, so two processes never capture one twice.
const RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

export default async function captureVerifiedCryptoPayments(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const summary = await sweepCryptoCaptures(container, {
      createdAfter: new Date(Date.now() - RECENT_WINDOW_MS),
      limit: 200,
    })
    if (summary.captured || summary.failed) {
      logger.info(
        `[crypto-capture] candidates=${summary.candidates} due=${summary.due} captured=${summary.captured} failed=${summary.failed}`
      )
    }
  } catch (error) {
    logger.error(`[crypto-capture] run failed: ${(error as Error).message}`)
  }
}

export const config = {
  name: "capture-verified-crypto-payments",
  schedule: "*/2 * * * *",
}
