import { getAuthHeaders } from "@lib/data/cookies"
import { getTrackingConfig } from "@lib/tracking/config"
import { getRuntimeBackendUrl } from "@lib/util/backend-url"
import { getRequestShopperIp } from "@lib/util/shopper-ip"
import { NextRequest, NextResponse } from "next/server"

// POST /api/vt/link { visitor_id }
//
// Links this browser's visitor to the signed-in customer. The customer is
// decided by Medusa from the bearer token taken here from the httpOnly sign-in
// cookie (the browser cannot send it to Medusa itself); only the visitor id
// comes from the browser, and Medusa never moves a visitor that already belongs
// to someone else. Answers 204, or { kind } (login or signup) when a new link was made.
const done = () => new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } })

export async function POST(request: NextRequest) {
  if (!getTrackingConfig().enabled) return done()
  // Same-site calls only (a cross-site page cannot make a signed-in browser link a visitor).
  const site = request.headers.get("sec-fetch-site")
  if (site && site !== "same-origin" && site !== "none") return done()

  const body = (await request.json().catch(() => null)) as { visitor_id?: unknown } | null
  const visitorId = typeof body?.visitor_id === "string" ? body.visitor_id : ""
  if (!/^[a-f0-9]{32}$/.test(visitorId)) return done()

  const auth = await getAuthHeaders()
  if (!("authorization" in auth)) return done()

  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-publishable-api-key": process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY ?? "",
    authorization: auth.authorization,
  }
  const ip = await getRequestShopperIp()
  if (ip) headers["x-forwarded-for"] = ip
  try {
    const res = await fetch(`${getRuntimeBackendUrl()}/store/visitor-events/link`, {
      method: "POST",
      headers,
      body: JSON.stringify({ visitor_id: visitorId }),
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    })
    // A new link says whether it was a sign-in or a new account, so the page can send the pixel event.
    const answer = res.ok ? ((await res.json().catch(() => null)) as { kind?: unknown } | null) : null
    if (answer?.kind === "login" || answer?.kind === "signup") {
      return NextResponse.json({ kind: answer.kind }, { headers: { "Cache-Control": "no-store" } })
    }
  } catch {
    // Linking is best effort.
  }
  return done()
}
