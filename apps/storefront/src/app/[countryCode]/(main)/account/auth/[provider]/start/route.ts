import { getAuthHeaders } from "@lib/data/cookies"
import { privateRedirect, publicUrl } from "@lib/social/redirect"
import { beginProviderFlow, setOAuthStart } from "@lib/social/server"
import { isSocialProvider, safeReturnTo } from "@lib/social/shared"
import { NextRequest, NextResponse } from "next/server"

export const dynamic = "force-dynamic"

// GET /{country}/account/auth/{google|apple}/start?returnTo=/us/cart&mode=connect
// Asks the backend for the provider's authorize URL, remembers the state (and where the shopper
// started) in an httpOnly cookie bound to this browser, and sends the shopper to the provider.
// A plain link, never prefetched: the response sets a cookie.
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ countryCode: string; provider: string }> }
) {
  const { countryCode, provider } = await params
  if (!isSocialProvider(provider)) {
    return new NextResponse("Not found", { status: 404 })
  }

  const wantsConnect = req.nextUrl.searchParams.get("mode") === "connect"
  const signedIn = Object.keys(await getAuthHeaders()).length > 0
  const mode = wantsConnect ? "connect" : "sign_in"
  const fallbackReturn = mode === "connect" ? `/${countryCode}/account/profile` : `/${countryCode}/account`
  const returnTo = safeReturnTo(req.nextUrl.searchParams.get("returnTo"), countryCode)
  const landing = returnTo === `/${countryCode}/account` ? fallbackReturn : returnTo

  const fail = (code: string, to = landing) => {
    const url = publicUrl(req, to)
    url.searchParams.set("social_error", code)
    return privateRedirect(url)
  }

  if (mode === "connect" && !signedIn) {
    return fail("signin_required", `/${countryCode}/account`)
  }

  const flow = await beginProviderFlow(provider)
  if (!flow) {
    return fail("unavailable")
  }

  await setOAuthStart({ provider, state: flow.state, returnTo: landing, mode })
  return privateRedirect(new URL(flow.location))
}
