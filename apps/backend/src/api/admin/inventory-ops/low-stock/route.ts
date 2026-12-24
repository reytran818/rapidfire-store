import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { countStates, sortByUrgency } from "../../../../lib/inventory/low-stock/evaluate"
import { loadStockRows } from "../../../../lib/inventory/low-stock/run"
import { parseOrThrow } from "../helpers"

const QuerySchema = z.object({
  state: z.enum(["attention", "low", "out", "no_stock_level", "all"]).default("attention"),
  q: z.string().trim().max(120).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(50),
})

// GET /admin/inventory-ops/low-stock?state=attention|low|out|all&q=&offset=&limit=
// Inventory items at the warehouse against their alert level (variant, then product, then
// the store default from the Buying settings). "attention" = low, out or no_stock_level (a published, managed item with no level at the warehouse).
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const q = parseOrThrow(QuerySchema, req.query)
  const { rows, default_threshold } = await loadStockRows(req.scope)
  const needle = q.q?.toLowerCase()
  const matching = rows.filter(
    (r) => !needle || r.label.toLowerCase().includes(needle) || (r.sku ?? "").toLowerCase().includes(needle)
  )
  const wanted = matching.filter((r) => (q.state === "all" ? true : q.state === "attention" ? r.state !== "ok" : r.state === q.state))
  const sorted = sortByUrgency(wanted)
  res.json({
    counts: countStates(rows),
    default_threshold,
    count: sorted.length,
    offset: q.offset,
    limit: q.limit,
    items: sorted.slice(q.offset, q.offset + q.limit),
  })
}
