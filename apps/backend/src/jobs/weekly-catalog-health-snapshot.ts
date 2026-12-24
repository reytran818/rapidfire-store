import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { isBriefWindow } from "../lib/forecasting/brief"
import { recordWeeklySnapshot } from "../lib/catalog-health/snapshot"

// Stores the catalog health summary once a week (Mondays from 08:00 America/Los_Angeles, DST-safe like the weekly brief;
// cron is server time so it wakes hourly). A week already stored is skipped, so the hourly wake-ups and two processes
// are harmless, and a failed run is retried by the next wake-up. Counts only; logs counts only.
export default async function weeklyCatalogHealthSnapshotJob(container: MedusaContainer, clock: unknown = Date.now()) {
  const now = typeof clock === "number" && Number.isFinite(clock) ? clock : Date.now()
  if (!isBriefWindow(now)) return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as { info(m: string): void; error(m: string): void }
  try {
    const outcome = await recordWeeklySnapshot(container, now)
    if (outcome === "recorded") logger.info("[catalog-health] weekly snapshot recorded")
  } catch (error) {
    logger.error(`[catalog-health] weekly snapshot failed: ${(error as Error).message}`)
  }
}

export const config = {
  name: "weekly-catalog-health-snapshot",
  schedule: "25 * * * *",
}
