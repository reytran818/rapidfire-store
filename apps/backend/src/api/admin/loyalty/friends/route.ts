import { historyPage } from "../../../../modules/loyalty/lib/friends"
import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { parseOrThrow } from "../../../../lib/affiliate/http"
import { loyaltyService } from "../../../../lib/loyalty/service"

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  const { offset, reference } = parseOrThrow(z.object({
    offset: z.coerce.number().int().min(0).default(0),
    reference: z.string().trim().regex(/^[a-zA-Z0-9_-]{1,128}$/).optional(),
  }), req.query)
  res.json(await loyaltyService(req.scope).friendTransaction(db => historyPage(db, offset, reference)))
}
