import { z } from "@medusajs/framework/zod"
import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { KnexLike } from "../../../../lib/inventory/ledger-store"
import { loadStockRows } from "../../../../lib/inventory/low-stock/run"
import { dbOf } from "../../../../lib/inventory/settle"
import { cachedOrderFacts } from "../../../../lib/reports/facts"
import { buildFlywheel, type LiveStock } from "../../../../lib/reports/flywheel/build"
import { DEFAULT_WEEKS, MAX_WEEKS } from "../../../../lib/reports/flywheel/weeks"
import { parseOrThrow } from "../../inventory-ops/helpers"

const QuerySchema = z.object({
  weeks: z.coerce.number().int().min(1).max(MAX_WEEKS).default(DEFAULT_WEEKS),
})

// GET /admin/reports/flywheel?weeks=8
// The few input numbers the weekly review looks at, one row per metric, one point per Los Angeles week
// (Monday start). Read-only. Order facts are the sales report's own cached facts, so revenue-based rows agree
// with it. Permission: reports.view (the /admin/reports/* policy). Bodies of notes and emails are never read.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const q = parseOrThrow(QuerySchema, req.query)
  const now = Date.now()
  const facts = await cachedOrderFacts(req.scope, now)
  const stock = await loadStockRows(req.scope)
  const sizes = stock.rows.flatMap((r) => r.sizes).filter((s) => s.purchasable_units !== null)
  const liveStock: LiveStock = sizes.length ? { sizes: sizes.length, out: sizes.filter((s) => s.purchasable_units === 0).length } : null
  const flywheel = await buildFlywheel({ db: dbOf(req.scope) as KnexLike, facts, now, weeks: q.weeks, liveStock })
  res.setHeader("Cache-Control", "private, no-store")
  res.json(flywheel)
}
