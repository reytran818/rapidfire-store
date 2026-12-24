import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { runLowStockDigest } from "../lib/inventory/low-stock/run"

// Daily low-stock digest to STAFF_ALERT_EMAILS. Cron is server time (the VPS is
// not in Los Angeles), so the job wakes every 30 minutes and acts from 08:00
// America/Los_Angeles; the email's idempotency key carries the Los Angeles day, so
// it goes out once per recipient per day however often this wakes (a failed send is
// retried by the next wake-up). Nothing is sent when nothing is low.
// Set LOW_STOCK_DIGEST=off to disable. Logs counts only.
export default async function lowStockDigestJob(container: MedusaContainer, clock: unknown = Date.now()) {
  const now = typeof clock === "number" && Number.isFinite(clock) ? clock : Date.now()
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as { info(m: string): void; error(m: string): void }
  try {
    const result = await runLowStockDigest(container, { now })
    if (result.status === "sent" && (result.sent > 0 || result.failed > 0)) {
      logger.info(
        `[low-stock] digest: ${result.out} out, ${result.low} low; sent=${result.sent} skipped=${result.skipped} failed=${result.failed}`
      )
    }
  } catch (error) {
    logger.error(`[low-stock] digest failed: ${(error as Error).message}`)
  }
}

export const config = {
  name: "low-stock-digest",
  schedule: "*/30 * * * *",
}
