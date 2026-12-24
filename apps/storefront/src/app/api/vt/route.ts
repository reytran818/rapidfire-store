import { getTrackingConfig } from "@lib/tracking/config"
import { getRuntimeBackendUrl } from "@lib/util/backend-url"
import { getRequestShopperIp } from "@lib/util/shopper-ip"
import { NextRequest, NextResponse } from "next/server"

// POST /api/vt  (first-party tracking beacon)
//
// The browser sends batched events here with navigator.sendBeacon (same origin,
// so no CORS preflight and no publishable key in page code). This route checks
// the size, forwards the body to Medusa's POST /store/visitor-events with the
// shopper's address in x-forwarded-for (Medusa keeps only a keyed hash of it),
// the browser's user agent, and Cloudflare's location headers, and always
// answers 204: a beacon ignores the answer, and a bot learns nothing. All real
// validation, bot filtering and rate limiting happen in Medusa.
//
// Off (204, nothing forwarded) unless TRACKING_ENABLED=true. Network only in
// the service worker (a POST, and /api/* is never cached).
const MAX_BYTES = 24_000
const FORWARDED = ["user-agent", "cf-ipcountry", "cf-region", "cf-region-code", "cf-ipcity"] as const

const done = () => new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } })

export async function POST(request: NextRequest) {
  if (!getTrackingConfig().enabled) return done()

  const declared = Number(request.headers.get("content-length") ?? 0)
  if (declared > MAX_BYTES) return done()
  const text = await request.text().catch(() => "")
  if (!text || text.length > MAX_BYTES) return done()
  try {
    JSON.parse(text)
  } catch {
    return done()
  }

  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-publishable-api-key": process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY ?? "",
  }
  for (const name of FORWARDED) {
    const value = request.headers.get(name)
    if (value) headers[name] = value
  }
  const ip = await getRequestShopperIp()
  if (ip) headers["x-forwarded-for"] = ip

  try {
    await fetch(`${getRuntimeBackendUrl()}/store/visitor-events`, {
      method: "POST",
      headers,
      body: text,
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    })
  } catch {
    // Tracking never reports a failure to the page.
  }
  return done()
}
