import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { sendCampaignBatch } from "../../../../../lib/campaigns/send"
import { campaignFrom, parseOrThrow, SendBody } from "../helpers"

// POST /admin/email/campaigns/send {campaign, cursor?, batch_size?, acknowledge_flags?}
// One batch (default 50, at most 100) to the opted-in audience, each message through sendMarketingEmail. The answer holds
// next_cursor: send it back to continue; null means everyone has been reached. Repeating a batch, or the whole
// campaign, mails nobody twice (idempotent per campaign name and recipient). Refused while campaigns_enabled is off.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(SendBody, req.body)
  const result = await sendCampaignBatch(req.scope, campaignFrom(body.campaign), {
    cursor: body.cursor ?? null,
    batchSize: body.batch_size,
    acknowledgeFlags: body.acknowledge_flags === true,
  })
  res.setHeader("Cache-Control", "private, no-store")
  res.json(result)
}
