import { requireSearchChannels } from "../../../lib/search/channel-scope"
import { getRateLimitStore } from "../../../lib/rate-limit/store"
import type { MedusaResponse, MedusaStoreRequest } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { LOW_RESULT_HITS } from "../../../lib/forecasting/config"
import { recordSearchDemand } from "../../../lib/forecasting/search-demand"
import { getSearchBudget } from "../../../lib/search/budget"
import { demandHitCount } from "../../../lib/search/demand"
import { MAX_QUERY_CHARS } from "../../../lib/search/normalize"
import { createSearchDb } from "../../../lib/search/service-db"
import { callerOf, parseSearchQuery } from "../../../lib/search/http"
import { hit, limitsFor, loadLimits } from "../../../lib/search/rate-limit"
import { smartSearch } from "../../../lib/search/smart-search"
import { getSharedStore } from "../../../lib/search/store"

// GET /store/smart-search?q=&limit=&offset=&mode=instant|smart|auto
//
// Returns { hits, filters, explanation, mode_used, took_ms, total, parser, relaxed, unmapped }.
// Instant layer: Postgres full-text + trigram, no AI. Smart layer: rule parser,
// then (only for intent queries, only when AI is configured) a model parse that
// is validated against the live catalog; any model problem falls back silently.
// Needs the publishable key like every /store route (Medusa enforces it).
export async function GET(req: MedusaStoreRequest, res: MedusaResponse) {
  const salesChannelIds = requireSearchChannels(req.publishable_key_context?.sales_channel_ids)
  const store = getSharedStore()
  const caller = callerOf(req)
  // Loopback callers (the storefront server, nginx) are trusted for the shopper address they forward
  // (x-forwarded-for / x-real-ip, read only when the TCP peer is loopback). Loopback traffic without
  // one shares a single, larger bucket: it is never unlimited, for requests or for model calls.
  const limits = limitsFor(loadLimits(), caller.attributed)
  const { q, typed, limit, offset, mode } = parseSearchQuery(req.query as Record<string, unknown>)

  const decision = await hit(getRateLimitStore(), "search", caller.key, limits.search_per_minute)
  if (!decision.allowed) {
    res.setHeader("Retry-After", String(decision.retry_after_sec))
    res.status(429).json({ type: "too_many_requests", message: "Too many searches, slow down a little." })
    return
  }

  const db = createSearchDb(req.scope)
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as { info: (m: string) => void }
  const result = await smartSearch(
    {
      db,
      store,
      limits,
      budget: getSearchBudget(db),
      onModelCall: (outcome, cost) => {
        logger.info(
          outcome.ok
            ? `[smart-search] model ok model=${outcome.model} ms=${outcome.ms} in=${outcome.usage.input_tokens} out=${outcome.usage.output_tokens} cache_read=${outcome.usage.cache_read_input_tokens} cache_write=${outcome.usage.cache_creation_input_tokens} cost_usd=${cost}`
            : `[smart-search] model fallback model=${outcome.model} reason=${outcome.reason} ms=${outcome.ms} cost_usd=${cost}`
        )
      },
    },
    {
      q,
      typed,
      limit,
      offset,
      mode,
      ip: caller.key,
      salesChannelIds,
    }
  )

  // Searches that find little or nothing feed the buyer copilot's "lost demand".
  // Fire-and-forget: never throws, keeps only 0-2 result queries, strips PII. A relaxed search
  // (filters dropped to avoid an empty page) is lost demand with partial matches: see demand.ts.
  // Only the first page counts: "Next page" repeats the same search, and counting it again would inflate the
  // Buying page's lost demand for that query (audit 8, finding 3).
  if (q && offset === 0) {
    // The caller key (shopper IP, or /64 for IPv6) is passed as the `source`: the forecasting lane keeps only a
    // keyed hash, to tell one searcher repeating a query from several.
    recordSearchDemand(
      q.slice(0, MAX_QUERY_CHARS),
      demandHitCount({ total: result.total ?? result.hits.length, relaxed: result.relaxed }, LOW_RESULT_HITS),
      req.scope,
      Date.now(),
      caller.attributed ? caller.key : null
    )
  }

  // Stock and price move: never cache this at the edge.
  res.setHeader("Cache-Control", "private, no-store")
  res.setHeader("Server-Timing", `app;dur=${result.took_ms}`)
  res.json(result)
}
