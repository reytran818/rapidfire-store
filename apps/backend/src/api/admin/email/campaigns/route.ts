import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { CAMPAIGN_LIMITS } from "../../../../lib/campaigns/campaign"
import { CAMPAIGN_BATCH_DEFAULT, CAMPAIGN_BATCH_MAX, campaignAudienceSummary } from "../../../../lib/campaigns/send"

// GET /admin/email/campaigns
// The switch, readiness and the audience COUNT (confirmed marketing consent and not suppressed). No addresses are
// returned and nothing is sent. Readable with marketing.stats: the number is not personal data.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const summary = await campaignAudienceSummary(req.scope)
  res.setHeader("Cache-Control", "private, no-store")
  res.json({ ...summary, limits: { ...CAMPAIGN_LIMITS, batch_default: CAMPAIGN_BATCH_DEFAULT, batch_max: CAMPAIGN_BATCH_MAX } })
}
