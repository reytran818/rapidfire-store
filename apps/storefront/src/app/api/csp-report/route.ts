import { WindowLimiter } from "@lib/monitoring/limiter"
import { summariseCspReport } from "@lib/monitoring/csp-report"
import { getRequestShopperIp } from "@lib/util/shopper-ip"
import { NextRequest, NextResponse } from "next/server"

// POST /api/csp-report: where the browser sends Content-Security-Policy violation reports (report-uri in
// security-headers.js). Each report is reduced to the directive, the blocked ORIGIN and the page PATH
// (lib/monitoring/csp-report.ts) and logged. Nothing is stored or forwarded. Capped in size and rate (per
// process: with two workers the cap is per worker; 15 a minute per address). Always 204.
const MAX_BYTES = 8_000
const PER_MINUTE = 60
const perIp = new WindowLimiter(60_000, 15)
const overall = new WindowLimiter(60_000, PER_MINUTE)

const done = () => new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } })

export async function POST(request: NextRequest) {
  // Per shopper address first (one noisy browser cannot use the shared budget up), then the overall cap.
  if (!perIp.allow(await getRequestShopperIp())) return done()
  if (!overall.allow("all")) return done()
  const declared = Number(request.headers.get("content-length") ?? 0)
  if (declared > MAX_BYTES) return done()
  const text = await request.text().catch(() => "")
  if (!text || text.length > MAX_BYTES) return done()
  try {
    for (const v of summariseCspReport(JSON.parse(text))) {
      console.warn(`[csp] ${v.disposition} ${v.directive} blocked=${v.blocked || "-"} page=${v.page || "-"}`)
    }
  } catch {
    // Not JSON: ignore.
  }
  return done()
}
