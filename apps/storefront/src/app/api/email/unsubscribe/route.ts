import { getRuntimeBackendUrl } from "@lib/util/backend-url"
import { getRequestShopperIp } from "@lib/util/shopper-ip"
import { NextRequest, NextResponse } from "next/server"

// RFC 8058 one-click unsubscribe, the URL in the List-Unsubscribe header of reminder and offer email.
//   POST /api/email/unsubscribe?t=TOKEN   mail providers and clients POST here (body: List-Unsubscribe=One-Click);
//                                         unsubscribes at once, no page, no login.
//   GET  /api/email/unsubscribe?t=TOKEN   never unsubscribes (link scanners open links); sends a person to the page
//                                         with the one-button confirmation.
// The token is signed by the backend and only names an email-preference row; nothing personal is in the URL.
const TOKEN = /^[A-Za-z0-9._-]{20,600}$/

export async function POST(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("t") ?? ""
  if (!TOKEN.test(token)) {
    return NextResponse.json({ ok: false }, { status: 400, headers: { "Cache-Control": "no-store" } })
  }
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-publishable-api-key": process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY ?? "",
  }
  const ip = await getRequestShopperIp()
  if (ip) headers["x-forwarded-for"] = ip
  try {
    const response = await fetch(`${getRuntimeBackendUrl()}/store/email/unsubscribe`, {
      method: "POST",
      headers,
      body: JSON.stringify({ token }),
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    })
    return NextResponse.json({ ok: response.ok }, { status: response.ok ? 200 : response.status === 400 ? 400 : 502, headers: { "Cache-Control": "no-store" } })
  } catch {
    return NextResponse.json({ ok: false }, { status: 502, headers: { "Cache-Control": "no-store" } })
  }
}

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("t") ?? ""
  // A relative Location: the redirect never depends on the Host header of the request.
  const location = TOKEN.test(token) ? `/us/unsubscribe?t=${encodeURIComponent(token)}` : "/us/unsubscribe"
  return new NextResponse(null, { status: 303, headers: { Location: location, "Cache-Control": "no-store" } })
}
