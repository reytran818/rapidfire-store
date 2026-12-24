import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ipinfoToken, isTrackingEnabled } from "../../../../../lib/visitor-tracking/config"
import { healthView, lookupLimits } from "../../../../../lib/visitor-tracking/ip-info"
import { failureCode } from "../../../../../lib/visitor-tracking/safe-log"
import { dbOf } from "../../../../../lib/visitor-tracking/service-access"

// GET /admin/visitors/stats/ipinfo (visitors.view): the ipinfo health line. Whether a token is configured (never the
// token or any digest of it), which field groups the plan returns, the last success and failure kind, the lookups
// charged against the rolling budget and the queue counts. No IP address is returned.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  const token = ipinfoToken()
  try {
    const view = await healthView(dbOf(req.scope), token, new Date(), lookupLimits())
    res.json({ tracking_enabled: isTrackingEnabled(), ...view })
  } catch (error) {
    // A fixed message and an allow-listed code: a database message can carry bound addresses.
    res.status(500).json({ type: "unexpected_state", message: `ipinfo health unavailable (code ${failureCode(error)})` })
  }
}
