import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { withChanges } from "../../../../lib/catalog-health/history"
import { catalogHealthService } from "../../../../lib/catalog-health/snapshot"
import { parseOrThrow } from "../../inventory-ops/helpers"

const QuerySchema = z.object({ weeks: z.coerce.number().int().min(1).max(104).default(12) })

// GET /admin/catalog-health/history?weeks=12   (catalog.view, read-only)
// The weekly catalog health summaries, newest first, each with its change against the week before (negative = better).
// Written by the job weekly-catalog-health-snapshot (Mondays); counts only. Empty until the first Monday run.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const q = parseOrThrow(QuerySchema, req.query)
  const rows = (await catalogHealthService(req.scope).listCatalogHealthSnapshots({}, { order: { week_key: "DESC" }, take: q.weeks + 1 })) as unknown as Parameters<typeof withChanges>[0]
  const history = withChanges(rows)
  res.json({ weeks: q.weeks, count: Math.min(history.length, q.weeks), snapshots: history.slice(0, q.weeks) })
}
