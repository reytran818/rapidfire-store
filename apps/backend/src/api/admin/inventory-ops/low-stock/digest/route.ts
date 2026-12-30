import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { buildDigest } from "../../../../../lib/inventory/low-stock/digest"
import { loadStockRows, newlyOutOfStockIds, runLowStockDigest, digestEnabled } from "../../../../../lib/inventory/low-stock/run"
import { loadEmailRuntimeConfig } from "../../../../../lib/email/config"
import { recipientsFor } from "../../../../../lib/email/recipients"
import { dbOf } from "../../../../../lib/inventory/settle"

// GET  /admin/inventory-ops/low-stock/digest   what today's digest would contain (counts) and who would get it (a number)
// POST /admin/inventory-ops/low-stock/digest   send it now (same once-per-recipient-per-day rule as the job)
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { rows, location_id } = await loadStockRows(req.scope)
  const newly = location_id ? await newlyOutOfStockIds(dbOf(req.scope), location_id) : new Set<string>()
  const d = buildDigest(rows, newly)
  res.json({
    enabled: digestEnabled(),
    recipients: recipientsFor(loadEmailRuntimeConfig(), "low_stock").length,
    out: d.counts.out,
    low: d.counts.low,
    no_stock_level: d.counts.no_stock_level,
    newly_out: d.newly_out.length,
  })
}

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.json(await runLowStockDigest(req.scope, { force: true }))
}
