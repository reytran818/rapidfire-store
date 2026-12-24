import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { parseIdList, requireSalesChannelIds, setPrivateNoStore, setServerTiming } from "../../../../lib/recommendations/http"
import { recentlyViewed } from "../../../../lib/recommendations/service"

// POST /store/recommendations/recently-viewed { product_ids: string[] }
// GET  /store/recommendations/recently-viewed?ids=a,b,c   (deprecated, kept for one release)
// The recently viewed list lives in the browser only; this turns its ids into
// cards. Unknown, unpublished and malformed ids are dropped (checked live, so a
// product unpublished a minute ago is already gone); order is kept.
// POST keeps the browsing list out of URLs, access logs and proxies; the GET form
// answers with a `Deprecation: true` header whenever `ids` is in the URL.
async function respond(req: MedusaRequest, res: MedusaResponse, ids: string[], startedAt: number) {
  setPrivateNoStore(res)
  const body = await recentlyViewed(req.scope, ids, requireSalesChannelIds(req))
  setServerTiming(res, startedAt)
  res.json(body)
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = (req.body ?? {}) as { product_ids?: unknown }
  await respond(req, res, parseIdList(body.product_ids), performance.now())
}

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  if (req.query.ids !== undefined) {
    res.setHeader("Deprecation", "true")
  }
  await respond(req, res, parseIdList(req.query.ids), performance.now())
}
