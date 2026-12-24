import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { dailyCsv, methodsCsv, ordersCsv } from "../../../../../lib/reports/csv"
import { cachedOrderFacts, factsGeneratedAt, freshOrderFacts } from "../../../../../lib/reports/facts"
import { CsvQuerySchema, paramsFrom } from "../../../../../lib/reports/range"
import { parseOrThrow } from "../../../inventory-ops/helpers"

// GET /admin/reports/sales/csv?kind=days|methods|orders&from=&to=&include_legacy=&exclude_testers=&basis=placed|cash&fresh=1
// CSV with every cell guarded against spreadsheet formulas. No customer names, emails or addresses.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const q = parseOrThrow(CsvQuerySchema, req.query)
  const params = paramsFrom(q)
  const facts = await (q.fresh ? freshOrderFacts(req.scope) : cachedOrderFacts(req.scope))
  const stamp = factsGeneratedAt() ?? new Date().toISOString()
  const body =
    q.kind === "methods" ? methodsCsv(facts, params, stamp) : q.kind === "orders" ? ordersCsv(facts, params, stamp) : dailyCsv(facts, params, stamp)
  res.setHeader("Content-Type", "text/csv; charset=utf-8")
  res.setHeader("Content-Disposition", `attachment; filename="sales-${q.kind}-${params.basis}-${params.from}-to-${params.to}.csv"`)
  res.setHeader("Cache-Control", "no-store")
  res.send(body)
}
