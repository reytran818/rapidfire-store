import { getTrackingConfig } from "@lib/tracking/config"
import { DNSS_COOKIE } from "@lib/tracking/consent"
import { getRuntimeBackendUrl } from "@lib/util/backend-url"
import { getRequestShopperIp } from "@lib/util/shopper-ip"
import { NextRequest, NextResponse } from "next/server"

// POST /api/vt/location { vid, sid?, lat, lon, accuracy, path?, t? }
//
// The point a visitor shares by tapping "Use my location" in the delivery address sheet. Forwarded to
// Medusa's POST /store/visitor-events/location with the shopper's address in x-forwarded-for, which
// validates, rate limits and stores it. Same-site calls only. Off (204) unless TRACKING_ENABLED=true, and
// nothing is forwarded (204) when the request carries Global Privacy Control or the "Do Not Sell or Share" cookie.
const MAX_BYTES = 1_000
const done = (status = 204) => new NextResponse(null, { status, headers: { "Cache-Control": "no-store" } })

/** Global Privacy Control (Sec-GPC header) or the "Do Not Sell or Share" cookie: the point is not forwarded. */
function optedOut(request: NextRequest): boolean {
  return request.headers.get("sec-gpc")?.trim() === "1" || request.cookies.get(DNSS_COOKIE)?.value === "1"
}

export async function POST(request: NextRequest) {
  if (!getTrackingConfig().enabled) return done()
  // Precise location honours the privacy choice in every consent mode (lib/tracking/device-location.ts).
  if (optedOut(request)) return done()
  const site = request.headers.get("sec-fetch-site")
  if (site && site !== "same-origin" && site !== "none") return done()
  const text = await request.text().catch(() => "")
  if (!text || text.length > MAX_BYTES) return done(400)
  try {
    JSON.parse(text)
  } catch {
    return done(400)
  }
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-publishable-api-key": process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY ?? "",
  }
  const ua = request.headers.get("user-agent")
  if (ua) headers["user-agent"] = ua
  const ip = await getRequestShopperIp()
  if (ip) headers["x-forwarded-for"] = ip
  try {
    const res = await fetch(`${getRuntimeBackendUrl()}/store/visitor-events/location`, {
      method: "POST",
      headers,
      body: text,
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    })
    const answer = res.ok ? ((await res.json().catch(() => null)) as { ok?: unknown } | null) : null
    return answer?.ok === true ? done(204) : done(422)
  } catch {
    return done(502)
  }
}
