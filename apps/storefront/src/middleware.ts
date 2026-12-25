import { HttpTypes } from "@medusajs/types"
import { NextFetchEvent, NextRequest, NextResponse } from "next/server"
import oldSiteRedirects from "./lib/redirects/generated/redirects.json"
import { getRegionMap } from "./lib/catalog/region-lookup"
import { MIDDLEWARE_BUDGET_MS } from "./lib/util/request-budget"
import { catalogSlugExists, classifyCatalogDetail, unknownSlugResponse } from "./lib/catalog/slug-gate"
import { isUnknownLegalAddress } from "./lib/content/legal-slugs"
import { canonicalHostname, isPublicRedirectRequest, matchOldSiteRedirect } from "./lib/redirects/matcher"

const BACKEND_URL = process.env.NEXT_PUBLIC_MEDUSA_BACKEND_URL
const PUBLISHABLE_API_KEY = process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY
const DEFAULT_REGION = process.env.NEXT_PUBLIC_DEFAULT_REGION || "us"

/**
 * Fetches regions from Medusa and sets the region cookie.
 * @param request
 * @param response
 */
async function getCountryCode(
  request: NextRequest,
  regionMap: Map<string, HttpTypes.StoreRegion | number>
) {
  let countryCode

  const urlCountryCode = request.nextUrl.pathname.split("/")[1]?.toLowerCase()

  // Cloudflare Workers provides country via request.cf.country
  const cloudflareCountryCode = (request as { cf?: { country?: string } }).cf?.country?.toLowerCase()

  // Vercel provides x-vercel-ip-country header
  const vercelCountryCode = request.headers
    .get("x-vercel-ip-country")
    ?.toLowerCase()

  if (urlCountryCode && regionMap.has(urlCountryCode)) {
    countryCode = urlCountryCode
  } else if (cloudflareCountryCode && regionMap.has(cloudflareCountryCode)) {
    countryCode = cloudflareCountryCode
  } else if (vercelCountryCode && regionMap.has(vercelCountryCode)) {
    countryCode = vercelCountryCode
  } else if (regionMap.has(DEFAULT_REGION)) {
    countryCode = DEFAULT_REGION
  } else if (regionMap.keys().next().value) {
    countryCode = regionMap.keys().next().value
  }

  return countryCode
}

/**
 * Middleware to handle region selection and onboarding status.
 */
function sameSiteRedirect(request: NextRequest, country?: string) {
  const headers = new Headers(request.headers)
  headers.set("x-rf-old-site-path", request.nextUrl.pathname + request.nextUrl.search)
  if (country) headers.set("x-rf-old-site-country", country)
  else headers.delete("x-rf-old-site-country")
  const handlerUrl = new URL(request.url)
  handlerUrl.pathname = "/api/old-site-redirect"
  handlerUrl.search = ""
  return NextResponse.rewrite(handlerUrl, { request: { headers } })
}

/**
 * A product, category or brand address the catalog does not have, or a legal address without a page, gets a real 404 that
 * no cache may keep. The page cannot do it (its shell is already streamed, so notFound() would be a stored 200):
 * lib/catalog/slug-gate.ts. Null for every other address.
 */
async function unknownAddress(request: NextRequest, deadline: number, event?: NextFetchEvent) {
  const { pathname } = request.nextUrl
  if (isUnknownLegalAddress(pathname)) return unknownSlugResponse(request)
  const detail = classifyCatalogDetail(pathname)
  if (!detail || !BACKEND_URL || !PUBLISHABLE_API_KEY) return null
  const exists = await catalogSlugExists(detail, {
    backendUrl: BACKEND_URL,
    publishableKey: PUBLISHABLE_API_KEY,
    deadline,
    waitUntil: (p) => event?.waitUntil(p),
  })
  return exists === false ? unknownSlugResponse(request) : null
}

/** POST is for a page's own actions. For any other POST, for PUT, DELETE and the like Next would render and store a page. */
const PAGE_METHODS = ["GET", "HEAD", "POST", "OPTIONS"]
/** The test Next itself uses to tell an action from any other POST. */
const isPageAction = ({ headers }: NextRequest) =>
  headers.has("next-action") || /^(application\/x-www-form-urlencoded$|multipart\/form-data)/.test(headers.get("content-type") ?? "")

export async function middleware(request: NextRequest, event?: NextFetchEvent) {
  const url = new URL(request.url)
  // The data address of Next's older kind of page. This shop has none, and Next would answer with the page and store it.
  if (url.pathname.startsWith("/_next/data/")) return unknownSlugResponse(request)
  if (!url.pathname.startsWith("/api/") && (!PAGE_METHODS.includes(request.method) || (request.method === "POST" && !isPageAction(request)))) {
    return new NextResponse(null, { status: 405, headers: { Allow: PAGE_METHODS.join(", ") } })
  }
  // The middleware's one share of the request budget (lib/util/request-budget.ts): every backend read below stops at it.
  const deadline = Date.now() + MIDDLEWARE_BUDGET_MS
  if (!isPublicRedirectRequest(url, request.method)) {
    // Never redirected: a private page, an action, or an address with a dot. That last one can be a page nobody has.
    const missing = ["GET", "HEAD"].includes(request.method) ? await unknownAddress(request, deadline, event) : null
    return missing ?? NextResponse.next()
  }
  const oldSiteDestination = matchOldSiteRedirect(
    new URL(request.url),
    oldSiteRedirects,
    request.headers.get("host") ?? request.nextUrl.host,
    process.env.CANONICAL_HOST,
    { method: request.method }
  )
  if (oldSiteDestination) {
    if (!oldSiteDestination.startsWith("/")) return NextResponse.redirect(oldSiteDestination, 301)
    return sameSiteRedirect(request)
  }
  if (/^\/(api|_next|images|assets|png|svg|jpg|jpeg|gif|webp)(?:\/|$)/.test(request.nextUrl.pathname)) {
    return NextResponse.next()
  }

  const cacheId = request.cookies.get("_medusa_cache_id")?.value || "public"

  // Never throws (lib/catalog/region-lookup.ts): a slow or failing backend falls back to the default region, so the
  // page itself answers instead of a platform error page.
  const regionMap = BACKEND_URL
    ? await getRegionMap({ backendUrl: BACKEND_URL, publishableKey: PUBLISHABLE_API_KEY ?? "", cacheId, deadline })
    : new Map<string, HttpTypes.StoreRegion>()
  const countryCode = await getCountryCode(request, regionMap)

  // if the country code is available, use it, otherwise use the default region
  const country = countryCode || DEFAULT_REGION
  const canonicalDestination = matchOldSiteRedirect(
    url,
    oldSiteRedirects,
    request.headers.get("host") ?? request.nextUrl.host,
    process.env.CANONICAL_HOST,
    { method: request.method, countryCode: country }
  )
  if (canonicalDestination) {
    if (canonicalDestination.startsWith("/")) return sameSiteRedirect(request, country)
    return new NextResponse(null, { status: 301, headers: { location: canonicalDestination } })
  }
  const firstPathSegment = request.nextUrl.pathname.split("/")[1]?.toLowerCase()
  const urlHasCountry = firstPathSegment === country.toLowerCase()

  if (urlHasCountry) {
    // No Set-Cookie here: catalog pages are cached at the edge and a cacheable response must not carry one. The cart
    // cache id cookie (`_medusa_cache_id`) is set by GET /api/shell, which every browser calls after hydration.
    return (await unknownAddress(request, deadline, event)) ?? NextResponse.next()
  }

  // if the url doesn't have the country, redirect to it
  const redirectPath =
    request.nextUrl.pathname === "/" ? "" : request.nextUrl.pathname
  const queryString = request.nextUrl.search || ""
  const canonical = canonicalHostname(process.env.CANONICAL_HOST)
  if (!canonical) return sameSiteRedirect(request, country)
  return NextResponse.redirect(`https://${canonical}/${country}${redirectPath}${queryString}`, 307)
}

export const config = {
  matcher: [
    // Private workflows and non-GET/HEAD requests pass through before redirect matching.
    "/:path*",
    "/((?!api|_next/static|_next/image|favicon.ico|images|assets|png|svg|jpg|jpeg|gif|webp).*)",
  ],
}
