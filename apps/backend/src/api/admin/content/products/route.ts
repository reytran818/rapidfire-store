import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { parseOrThrow } from "../../../../lib/affiliate/http"
import { loadContentFeed } from "../../../../lib/content-feed/load"

const QuerySchema = z.object({
  handle: z.string().trim().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(50),
})

// GET /admin/content/products?handle=&offset=&limit=   (read-only; the `content` role may call it)
// The facts a post may rest on, for PUBLISHED products only: dates (`published_at`, `first_in_stock_at`, and
// `new_since`, which is null unless the stock ledger saw the product's whole life, so imported stock is never called new),
// sellable units per size (reservations counted, pools and kits resolved), image alt text, and lab data with its
// COA status only (`lab.coa_backed`), never lab values or permission to quote them.
// No prices, costs, customers or orders. Say "new" or "just dropped" only when `new_since` is set and recent.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const q = parseOrThrow(QuerySchema, req.query)
  res.json(await loadContentFeed(req.scope, { handle: q.handle, offset: q.offset, limit: q.limit }))
}
