import { WindowLimiter } from "@lib/monitoring/limiter"
import { getRuntimeBackendUrl } from "@lib/util/backend-url"
import { getRequestShopperIp } from "@lib/util/shopper-ip"
import { NextRequest, NextResponse } from "next/server"

// POST /api/ce  (browser error beacon, see modules/monitoring/error-beacon.tsx)
// Forwards a small JSON report to Medusa's POST /store/client-errors with the shopper's IP (for its rate limit).
// The backend scrubs it (lib/client-errors/scrub.ts), drops duplicates and logs one line; it is OFF there unless
// CLIENT_ERROR_REPORTING=true. This route is also off unless the storefront env CLIENT_ERROR_REPORTING=true, and
// always answers 204. Network only in the service worker (a POST under /api/*).
const MAX_BYTES = 6_000
const perIp = new WindowLimiter(60_000, 10)
const overall = new WindowLimiter(60_000, 200)

const done = () => new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } })

export async function POST(request: NextRequest) {
  if ((process.env.CLIENT_ERROR_REPORTING ?? "").trim().toLowerCase() !== "true") return done()
  const ip = await getRequestShopperIp()
  if (!perIp.allow(ip) || !overall.allow("all")) return done()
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
  if (ip) headers["x-forwarded-for"] = ip
  try {
    await fetch(`${getRuntimeBackendUrl()}/store/client-errors`, {
      method: "POST",
      headers,
      body: text,
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    })
  } catch {
    // Monitoring never reports a failure to the page.
  }
  return done()
}
