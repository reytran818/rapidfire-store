import { bindFriend } from "@lib/data/friends"
import { getAuthHeaders, setAuthToken, getCacheTag } from "@lib/data/cookies"
import { transferCart } from "@lib/data/customer"
import { privateRedirect, publicUrl } from "@lib/social/redirect"
import {
  clearPendingSocialLink,
  completeSocialToken,
  exchangeProviderCallback,
  linkPendingIdentity,
  refreshCustomerToken,
  setAppleName,
  setPendingSocialLink,
  takeAppleUserJson,
  takeOAuthStart,
  tokenHasActor,
} from "@lib/social/server"
import { isSocialProvider, parseAppleUserName } from "@lib/social/shared"
import { revalidateTag } from "next/cache"
import { NextRequest, NextResponse } from "next/server"

export const dynamic = "force-dynamic"

type Params = { params: Promise<{ countryCode: string; provider: string }> }

// Apple answers with an HTTP POST (response_mode=form_post) from appleid.apple.com. A lax cookie is not
// sent on a cross-site POST, so the form is turned into a query string on a 303 GET to this same
// route, where the cookie is available again. The code and state are single use and short lived.
export async function POST(req: NextRequest, { params }: Params) {
  const { countryCode, provider } = await params
  if (!isSocialProvider(provider)) {
    return new NextResponse("Not found", { status: 404 })
  }
  let form: FormData
  try {
    form = await req.formData()
  } catch {
    return privateRedirect(errorUrl(req, `/${countryCode}/account`, "failed"), 303)
  }
  const target = publicUrl(req, `/${countryCode}/account/auth/${provider}/callback`)
  // The name Apple sends once travels in an httpOnly cookie, not in the URL (logs, history, Referer).
  await setAppleName(parseAppleUserName(form.get("user")))
  for (const key of ["code", "state", "error"]) {
    const value = form.get(key)
    if (typeof value === "string" && value && value.length < 4000) {
      target.searchParams.set(key, value)
    }
  }
  return privateRedirect(target, 303)
}

function errorUrl(req: NextRequest, path: string, code: string): URL {
  const url = publicUrl(req, path)
  url.searchParams.set("social_error", code)
  return url
}

// Completes a Google / Apple sign-in: checks the state against this browser's cookie, exchanges the
// code on the backend, then (sign-in) logs in / creates the customer / asks for proof, or (connect)
// adds the provider to the signed-in account. The session cookie is the same one email login sets.
export async function GET(req: NextRequest, { params }: Params) {
  const { countryCode, provider } = await params
  if (!isSocialProvider(provider)) {
    return new NextResponse("Not found", { status: 404 })
  }
  const query = req.nextUrl.searchParams
  const home = `/${countryCode}/account`

  const start = await takeOAuthStart()
  if (!start || start.provider !== provider || !query.get("state") || start.state !== query.get("state")) {
    return privateRedirect(errorUrl(req, home, "expired"))
  }
  const landing = start.returnTo
  const fail = (code: string) => privateRedirect(errorUrl(req, start.mode === "connect" ? landing : home, code))

  if (query.get("error")) {
    return fail("cancelled")
  }
  const code = query.get("code")
  if (!code) {
    return fail("failed")
  }

  let token = await exchangeProviderCallback(provider, {
    code,
    state: start.state,
    user: provider === "apple" ? await takeAppleUserJson() : undefined,
  })
  if (!token) {
    return fail("failed")
  }

  const completed = await completeSocialToken(token, start.mode)
  if (!completed) {
    return fail("failed")
  }

  if (start.mode === "connect") {
    const customerAuth = await getAuthHeaders()
    const customerToken = "authorization" in customerAuth ? customerAuth.authorization.replace(/^Bearer /, "") : null
    if (!customerToken) {
      return fail("signin_required")
    }
    if (completed.status !== "link_required") {
      return fail(completed.status === "conflict" ? "conflict" : "already_linked")
    }
    const outcome = await linkPendingIdentity(customerToken, {
      authIdentityId: completed.auth_identity_id,
      code: completed.code,
    })
    if (outcome !== "linked") {
      return fail(outcome === "mismatch" ? "mismatch" : outcome === "already_linked" ? "already_linked" : "expired")
    }
    const url = publicUrl(req, landing)
    url.searchParams.set("social_linked", provider)
    return privateRedirect(url)
  }

  if (completed.status === "conflict") {
    return fail("conflict")
  }
  if (completed.status === "rejected") {
    return fail("no_email")
  }
  if (completed.status === "link_required") {
    // A customer with this email already exists and has not been proven to be this shopper: they sign
    // in with the account's password (or claim it by email) and the identity is attached then.
    await setPendingSocialLink({
      provider: completed.provider,
      email: completed.email,
      authIdentityId: completed.auth_identity_id,
      code: completed.code,
      returnTo: landing,
    })
    const url = publicUrl(req, home)
    url.searchParams.set("social_link", completed.provider)
    return privateRedirect(url)
  }

  if (completed.needs_refresh || !tokenHasActor(token)) {
    const refreshed = await refreshCustomerToken(token)
    if (!refreshed) {
      return fail("failed")
    }
    token = refreshed
  }

  await clearPendingSocialLink()
  await setAuthToken(token)
  await bindFriend().catch(() => false)
  const customersTag = await getCacheTag("customers")
  if (customersTag) {
    revalidateTag(customersTag)
  }
  try {
    await transferCart() // returns a failure result instead of throwing; the sign-in goes on either way
  } catch {
    // The shopper is signed in; a bag that cannot be moved is not worth failing the sign-in for.
  }
  return privateRedirect(publicUrl(req, landing))
}
