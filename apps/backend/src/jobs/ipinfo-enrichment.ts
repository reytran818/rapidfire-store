import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { ipinfoToken, isTrackingEnabled } from "../lib/visitor-tracking/config"
import { type Fetcher, lookupLimits, runIpEnrichment } from "../lib/visitor-tracking/ip-info"
import { trackingFailureLine } from "../lib/visitor-tracking/safe-log"
import { dbOf } from "../lib/visitor-tracking/service-access"

// Every 2 minutes: looks up queued public IP keys (IPv4, IPv6 /64) at ipinfo, in ONE batch call per run (at most
// 100 keys, one total deadline, one retry), within the rolling per-minute and per-day budget, never on a shopper's
// request. Does nothing without TRACKING_ENABLED=true and IPINFO_TOKEN. Logs counts and failure kinds only, never an
// address or the token.
export default async function ipinfoEnrichment(container: MedusaContainer) {
  if (!isTrackingEnabled()) return
  const token = ipinfoToken()
  if (!token) return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const result = await runIpEnrichment(dbOf(container), { token, fetcher: fetch as unknown as Fetcher, limits: lookupLimits() })
    if (result.claimed > 0) {
      logger.info(`[visitor-tracking] ipinfo: ${result.saved} looked up, ${result.empty} without data, ${result.failed} retried later${result.failure ? ` (${result.failure})` : ""}`)
    } else if (result.skipped === "budget") {
      logger.info("[visitor-tracking] ipinfo: lookup budget spent, waiting for the next window")
    }
  } catch (error) {
    logger.error(trackingFailureLine("ipinfo enrichment", error))
  }
}

export const config = {
  name: "ipinfo-enrichment",
  schedule: "*/2 * * * *",
}
