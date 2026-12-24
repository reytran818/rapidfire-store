import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { cachedOrderFacts } from "../../../../lib/reports/facts"
import { bridgeIdentity, parsePeriod, totalsFor } from "../../../../lib/reporting-bridge/totals"

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const period = parsePeriod(req.query)
  res.json(period ? totalsFor(await cachedOrderFacts(req.scope), period) : bridgeIdentity())
}
