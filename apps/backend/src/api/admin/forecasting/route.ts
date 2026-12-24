import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { facets, filterItems, ListQuerySchema } from "../../../lib/forecasting/filters"
import { countWaiting, summaryWithWaiting } from "../../../lib/stock-alerts/waiting"
import { loadLatest, parseOrThrow, runView } from "./helpers"

// GET /admin/forecasting?view=needs_reorder|stockout_risk|low_cover|slow_movers|dead_stock|trending|rising|falling|new|lost_demand|out_of_stock
//   &brand=<slug|none>&category=<id>&confidence=low|medium|high&q=&sort=priority|cover|rate|qty|value|available|title|brand|confidence
//   &order=asc|desc&offset=&limit=
//
// Items of the latest forecast run with their plain-language reasons, the
// run summary (KPI tiles), counts per view and brand/category facets.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const query = parseOrThrow(ListQuerySchema, req.query)
  const { run, items } = await loadLatest(req)
  // Back-in-stock requests are lost-demand evidence: shoppers who asked to be told. Counts only, and a failure here
  // never breaks the forecast. The per-product counts feed the lost-demand view before it is paged.
  const all = await countWaiting(req.scope as never).catch(() => null)
  const { items: page, count, views } = filterItems(items, query, all?.by_product ?? {})
  const waiting = all
    ? { ...all, by_product: Object.fromEntries([...new Set(page.map((i) => i.product_id))].map((id) => [id, all.by_product[id] ?? 0])) }
    : null
  res.json({
    waiting: waiting ? { total: waiting.store_total, by_product: waiting.by_product } : null,
    run: runView(run),
    summary: summaryWithWaiting(run.summary, waiting ? waiting.store_total : null),
    settings: run.settings,
    items: page,
    count,
    offset: query.offset,
    limit: query.limit,
    views,
    facets: facets(items),
  })
}
