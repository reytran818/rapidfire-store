import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { campaignId } from "../../../../../lib/campaigns/campaign"
import { campaignProgress, previewCampaign } from "../../../../../lib/campaigns/send"
import { campaignFrom, parseOrThrow, PreviewBody } from "../helpers"

// POST /admin/email/campaigns/preview {campaign}
// Screens the text against the advertising rules and renders the message with a stand-in footer. Sends nothing.
// `already_sent` is how many emails of this campaign name the log already holds.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(PreviewBody, req.body)
  const campaign = campaignFrom(body.campaign)
  const preview = previewCampaign(campaign)
  res.setHeader("Cache-Control", "private, no-store")
  res.json({ ...preview, already_sent: await campaignProgress(req.scope, campaignId(campaign)) })
}
