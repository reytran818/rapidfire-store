import { requireSearchChannels } from "../../../../lib/search/channel-scope"
import { getRateLimitStore } from "../../../../lib/rate-limit/store"
import type { MedusaResponse, MedusaStoreRequest } from "@medusajs/framework/http"
import { createSearchDb } from "../../../../lib/search/service-db"
import { callerOf, parseSearchQuery } from "../../../../lib/search/http"
import { hit, limitsFor, loadLimits } from "../../../../lib/search/rate-limit"
import { suggest } from "../../../../lib/search/suggest"

// GET /store/smart-search/suggest?q=
//
// Type-ahead: { products, brands, categories, took_ms }. Served from an
// in-memory snapshot of the catalog, so it does not wait on the database
// unless the prefix matches almost nothing (typo fallback).
export async function GET(req: MedusaStoreRequest, res: MedusaResponse) {
  const salesChannelIds = requireSearchChannels(req.publishable_key_context?.sales_channel_ids)
  const caller = callerOf(req)
  const { q } = parseSearchQuery(req.query as Record<string, unknown>)

  // Same caller rules as /store/smart-search: forwarded shopper address from loopback peers only,
  // otherwise a shared (larger, never unlimited) loopback bucket.
  const decision = await hit(getRateLimitStore(), "suggest", caller.key, limitsFor(loadLimits(), caller.attributed).suggest_per_minute)
  if (!decision.allowed) {
    res.setHeader("Retry-After", String(decision.retry_after_sec))
    res.status(429).json({ type: "too_many_requests", message: "Too many requests, slow down a little." })
    return
  }

  const result = await suggest(
    { db: createSearchDb(req.scope) },
    q,
    salesChannelIds
  )
  res.setHeader("Cache-Control", "private, no-store")
  res.setHeader("Server-Timing", `app;dur=${result.took_ms}`)
  res.json(result)
}
