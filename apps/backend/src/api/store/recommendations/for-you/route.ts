import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { parseIdList, parseLimit, requireSalesChannelIds, resolveCustomerId, setPrivateNoStore, setServerTiming } from "../../../../lib/recommendations/http"
import { forYou } from "../../../../lib/recommendations/service"

// POST /store/recommendations/for-you { viewed?: string[], limit?: number }
// GET  /store/recommendations/for-you?viewed=id1,id2&limit=   (deprecated, kept for one release)
// A signed-in customer (history + viewed) or an anonymous session that sends
// its recently viewed ids. With neither, the most popular in-stock products.
// Every item carries a plain `reason` string. POST keeps the browsing list out of
// URLs, access logs and proxies; the GET form answers with a `Deprecation: true` header
// whenever `viewed` is in the URL.
async function respond(
  req: MedusaRequest,
  res: MedusaResponse,
  input: { viewed: unknown; limit: unknown },
  startedAt: number
) {
  setPrivateNoStore(res)
  const channels = requireSalesChannelIds(req)
  const customerId = await resolveCustomerId(req, res)
  const body = await forYou(req.scope, {
    customerId,
    viewedIds: parseIdList(input.viewed),
    limit: parseLimit(input.limit),
    salesChannelIds: channels,
  })
  setServerTiming(res, startedAt)
  res.json(body)
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = (req.body ?? {}) as { viewed?: unknown; limit?: unknown }
  await respond(req, res, { viewed: body.viewed, limit: body.limit ?? req.query.limit }, performance.now())
}

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  if (req.query.viewed !== undefined) {
    res.setHeader("Deprecation", "true")
  }
  await respond(req, res, { viewed: req.query.viewed, limit: req.query.limit }, performance.now())
}
