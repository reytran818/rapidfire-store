import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { sendCampaignTest } from "../../../../../lib/campaigns/send"
import { campaignFrom, parseOrThrow, TestBody } from "../helpers"

// POST /admin/email/campaigns/test {campaign}
// Sends a "[Test]" copy to the exact addresses on EMAIL_DEV_ALLOWLIST (staff). Works while campaigns are off. Needs a real
// provider and text that passes the advertising screen. Never reaches a customer.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(TestBody, req.body)
  const result = await sendCampaignTest(req.scope, campaignFrom(body.campaign))
  res.setHeader("Cache-Control", "private, no-store")
  res.json(result)
}
