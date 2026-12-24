import { parseOrThrow } from "../../../../../lib/affiliate/http"
import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { loadCampaignResults } from "../../../../../lib/campaigns/results"
import { dbOf } from "../../../../../lib/inventory/settle"

const querySchema = z.object({ days: z.coerce.number().int().min(1).max(90).default(7), limit: z.coerce.number().int().min(1).max(100).default(25) })

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { days, limit } = parseOrThrow(querySchema, req.query)
  const campaigns = await loadCampaignResults(dbOf(req.scope), days, limit)
  res.setHeader("Cache-Control", "private, no-store")
  res.json({ days, limit, campaigns, definition: "Paid, non-canceled native orders placed by recipients within the selected days after a successful send. Association only, not attribution. Testers excluded; a single order can follow several campaigns. No open or click tracking." })
}
