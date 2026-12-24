import { NextRequest, NextResponse } from "next/server"
import oldSiteRedirects from "../../../lib/redirects/generated/redirects.json"
import { isPublicRedirectRequest, matchOldSiteRedirect } from "../../../lib/redirects/matcher"

// Next's middleware adapter requires absolute Location URLs. An internal rewrite reaches this handler so the
// browser receives a relative Location without reflecting Host or adding an HTTP redirect hop.
export function GET(request: NextRequest) {
  const source = request.headers.get("x-rf-old-site-path") ?? ""
  const url = /^\/(?!\/)/.test(source) ? new URL(source, "http://redirect.invalid") : null
  const country = request.headers.get("x-rf-old-site-country")
  let location = url ? matchOldSiteRedirect(url, oldSiteRedirects, "", undefined, {
    method: request.method,
    countryCode: country && /^[a-z]{2}$/.test(country) ? country : undefined,
  }) : null
  let status = 301
  if (!location && url && country && /^[a-z]{2}$/.test(country) && isPublicRedirectRequest(url, request.method) && url.pathname.split("/")[1]?.toLowerCase() !== country) {
    location = `/${country}${url.pathname}${url.search}`
    status = 307
  }
  if (!location) return NextResponse.json({ ok: false }, { status: 400, headers: { "Cache-Control": "no-store" } })
  return new NextResponse(null, { status, headers: { location, "Cache-Control": "no-store" } })
}

export const HEAD = GET
