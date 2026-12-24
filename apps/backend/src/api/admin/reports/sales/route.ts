import { loadRemovals } from "../../../../lib/inventory/removal-report"
import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { dbOf } from "../../../../lib/inventory/settle"
import { cachedOrderFacts, factsGeneratedAt, freshOrderFacts, loadTopLines } from "../../../../lib/reports/facts"
import { paramsFrom, SalesQuerySchema } from "../../../../lib/reports/range"
import { countedInRange, summarize } from "../../../../lib/reports/summarize"
import { parseOrThrow } from "../../inventory-ops/helpers"

// GET /admin/reports/sales?from=YYYY-MM-DD&to=YYYY-MM-DD&include_legacy=&exclude_testers=&basis=placed|cash&fresh=1
// Default: the last 30 Los Angeles days. Per-day revenue, payment-method roll-up, paid vs unpaid,
// cancellations, refunds, new vs repeat, top products and variants. Admin auth only.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const q = parseOrThrow(SalesQuerySchema, req.query)
  const params = paramsFrom(q)
  const db = dbOf(req.scope)
  const facts = await (q.fresh ? freshOrderFacts(req.scope) : cachedOrderFacts(req.scope))
  const summary = summarize(facts, params)
  const top = await loadTopLines(db, countedInRange(facts, params).map((f) => f.id), 10)
  const removals = await loadRemovals(db, { from: params.from, to: params.to, calendar_days: true })
  // generated_at = when this process read the order facts (cached up to a minute), so two reads can be compared.
  res.json({
    removals,
    summary,
    top_products: top.products,
    top_variants: top.variants,
    timezone: "America/Los_Angeles",
    generated_at: factsGeneratedAt() ?? new Date().toISOString(),
  })
}
