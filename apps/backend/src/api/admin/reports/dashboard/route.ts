import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { dayKey } from "../../../../lib/forecasting/engine"
import { countStates } from "../../../../lib/inventory/low-stock/evaluate"
import { loadStockRows } from "../../../../lib/inventory/low-stock/run"
import { dbOf } from "../../../../lib/inventory/settle"
import { cachedOrderFacts, loadTopLines } from "../../../../lib/reports/facts"
import { shiftDay, SalesQuerySchema } from "../../../../lib/reports/range"
import { countedInRange, summarize } from "../../../../lib/reports/summarize"
import { parseOrThrow } from "../../inventory-ops/helpers"

// GET /admin/reports/dashboard?include_legacy=true&exclude_testers=true
// Today / last 7 days / last 30 days (America/Los_Angeles days), the 30-day daily series, top
// products and variants over 30 days, and the low-stock counts. Revenue counts PAID, not-canceled
// orders only (same test as the restock forecast). Cached for a minute per server process.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const q = parseOrThrow(SalesQuerySchema, req.query)
  const db = dbOf(req.scope)
  const now = Date.now()
  const today = dayKey(now)
  const options = { include_legacy: q.include_legacy, exclude_testers: q.exclude_testers }
  const facts = await cachedOrderFacts(req.scope, now)

  const windows = {
    today: summarize(facts, { from: today, to: today, ...options }),
    last_7_days: summarize(facts, { from: shiftDay(today, -6), to: today, ...options }),
    last_30_days: summarize(facts, { from: shiftDay(today, -29), to: today, ...options }),
  }
  const range30 = { from: shiftDay(today, -29), to: today, ...options }
  const ids = countedInRange(facts, range30).map((f) => f.id)
  const [top, stock] = await Promise.all([loadTopLines(db, ids, 8), loadStockRows(req.scope)])

  res.json({
    as_of: new Date(now).toISOString(),
    timezone: "America/Los_Angeles",
    windows,
    top_products: top.products,
    top_variants: top.variants,
    low_stock: { ...countStates(stock.rows), default_threshold: stock.default_threshold },
    imported_orders_in_history: facts.filter((f) => f.legacy).length,
  })
}
