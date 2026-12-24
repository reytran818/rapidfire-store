import { MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { parseOrThrow } from "../../../../lib/affiliate/http"
import { type Campaign, validateCampaign } from "../../../../lib/campaigns/campaign"

// Shared by the campaign routes: the strict request bodies. The campaign text itself is validated by validateCampaign
// (limits, one-line fields), then screened by the advertising rules inside the send functions.

export const PreviewBody = z.object({ campaign: z.unknown() }).strict()

export const TestBody = z.object({ campaign: z.unknown() }).strict()

export const SendBody = z
  .object({
    campaign: z.unknown(),
    cursor: z.string().min(1).max(100).nullable().optional(),
    batch_size: z.number().int().min(1).max(100).optional(),
    acknowledge_flags: z.boolean().optional(),
  })
  .strict()

export function campaignFrom(raw: unknown): Campaign {
  const checked = validateCampaign(raw)
  if (!checked.ok) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, checked.errors.join("; "))
  }
  return checked.campaign
}

export { parseOrThrow }
