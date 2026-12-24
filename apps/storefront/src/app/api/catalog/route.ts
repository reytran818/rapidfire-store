import { NextRequest, NextResponse } from "next/server"

import { WindowLimiter } from "@lib/monitoring/limiter"
import { getRequestShopperIp } from "@lib/util/shopper-ip"
import { queryCatalogPage } from "@lib/data/catalog-query"
import { parseFilters } from "@lib/util/catalog-filters"
import { MAX_PAGE_SIZE, PAGE_SIZE, parseScope } from "@lib/util/catalog-page"

// GET /api/catalog?cc=us&scope=all|category:<handle>|brand:<slug>&offset=0&limit=48&<filters as in the page URL>
//
// One page of a listing for "Load more" and for every filter, sort or search change. The catalog pages themselves are
// one static copy (docs/edge-caching.md) and cannot read a query string, so the browser asks here for anything that is
// not the default view. Anonymous prices and stock only; no cookie is read and the only header read is the caller address, for a rate limit. `/api/*` is `private, no-store`
// by the cache-header rules, so nothing here can end up in a shared cache.
export const dynamic = "force-dynamic"

const headers = { "Cache-Control": "private, no-store" }
// Each call filters and sorts the whole scope, so a flood of distinct searches could hog the event loop that also
// renders pages. A shopper browsing needs a handful a minute; the global ceiling bounds many addresses together.
// In process memory (two workers = two counters); no address leaves the process.
const perIp = new WindowLimiter(60_000, 90)
const unattributed = new WindowLimiter(60_000, 900)
const overall = new WindowLimiter(60_000, 1500)
const int = (raw: string | null, fallback: number) => {
  const n = Number(raw)
  return raw !== null && Number.isFinite(n) ? Math.floor(n) : fallback
}

export async function GET(request: NextRequest) {
  const ip = await getRequestShopperIp()
  if (!(ip ? perIp.allow(ip) : unattributed.allow("unknown")) || !overall.allow("all")) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { ...headers, "Retry-After": "30" } })
  }
  const params = request.nextUrl.searchParams
  const cc = (params.get("cc") ?? "us").toLowerCase()
  const scope = parseScope(params.get("scope") ?? "all")
  if (!/^[a-z]{2}$/.test(cc) || !scope) return NextResponse.json({ error: "Invalid request" }, { status: 400, headers })

  const filters = parseFilters(params)
  filters.q = filters.q.slice(0, 120)
  const offset = Math.min(Math.max(0, int(params.get("offset"), 0)), 100000)
  const limit = Math.min(Math.max(1, int(params.get("limit"), PAGE_SIZE)), MAX_PAGE_SIZE)

  try {
    const page = await queryCatalogPage(cc, scope, filters, { offset, limit, memo: true })
    if (!page) return NextResponse.json({ error: "Not found" }, { status: 404, headers })
    return NextResponse.json(page, { headers })
  } catch {
    return NextResponse.json({ error: "Unavailable" }, { status: 503, headers })
  }
}
