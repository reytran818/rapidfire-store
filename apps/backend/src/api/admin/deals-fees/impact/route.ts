import { parseOrThrow } from "../../../../lib/affiliate/http"
import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { loadDealImpact } from "../../../../lib/pricing-rules/impact"
import { dbOf } from "../../../../lib/inventory/settle"

const querySchema = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) })

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { days } = parseOrThrow(querySchema, req.query)
  const impact = await loadDealImpact(dbOf(req.scope), days)
  res.setHeader("Cache-Control", "private, no-store")
  res.json({ days, ...impact, definition: "Historical applied amounts and affected order counts on paid, non-canceled native orders placed in this window. Testers excluded. Includes shipping promotion adjustments. Original amounts before refunds, not profit or a proposal forecast. Currencies are separate." })
}
