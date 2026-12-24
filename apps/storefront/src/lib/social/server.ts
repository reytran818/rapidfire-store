import "server-only"
import { sdk } from "@lib/config"
import { withShopperIp } from "@lib/util/shopper-ip"
import { cookies as nextCookies } from "next/headers"
import { NO_SOCIAL_PROVIDERS, isSocialProvider } from "./shared"
import type { SocialProvider, SocialProviderFlags } from "./shared"

// Server side of Google / Apple sign-in. The two cookies are httpOnly and bound to the browser that
// started the flow; they are what stops a forged callback (login CSRF) from signing a shopper in as,
// or linking, someone else's identity.

const OAUTH_COOKIE = "rf_social_oauth"
const LINK_COOKIE = "rf_social_link"

const base = {
  httpOnly: true,
  // lax: the provider sends the shopper back with a top-level navigation (Apple through a POST we
  // turn into a GET redirect), which lax cookies survive and cross-site subrequests do not.
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
}

export type OAuthStart = {
  provider: SocialProvider
  state: string
  returnTo: string
  mode: "sign_in" | "connect"
}

export async function setOAuthStart(value: OAuthStart) {
  const cookies = await nextCookies()
  cookies.set(OAUTH_COOKIE, JSON.stringify(value), { ...base, maxAge: 15 * 60 })
}

export async function takeOAuthStart(): Promise<OAuthStart | null> {
  const cookies = await nextCookies()
  const raw = cookies.get(OAUTH_COOKIE)?.value
  cookies.set(OAUTH_COOKIE, "", { ...base, maxAge: 0 })
  if (!raw) {
    return null
  }
  try {
    const parsed = JSON.parse(raw) as Partial<OAuthStart>
    if (
      isSocialProvider(parsed.provider) &&
      typeof parsed.state === "string" &&
      typeof parsed.returnTo === "string" &&
      (parsed.mode === "sign_in" || parsed.mode === "connect")
    ) {
      return parsed as OAuthStart
    }
  } catch {
    // fall through
  }
  return null
}

// Apple sends the shopper's name once, in the POST body. It is kept for the redirect hop in a short-lived
// httpOnly cookie (names only), so it never travels in a URL.
const APPLE_USER_COOKIE = "rf_apple_user"

export async function setAppleName(name: { firstName?: string; lastName?: string }) {
  if (!name.firstName && !name.lastName) {
    return
  }
  const cookies = await nextCookies()
  cookies.set(APPLE_USER_COOKIE, JSON.stringify(name), { ...base, maxAge: 10 * 60 })
}

/** The name as Apple's `user` JSON (what the backend provider reads), or undefined. Consumed once. */
export async function takeAppleUserJson(): Promise<string | undefined> {
  const cookies = await nextCookies()
  const raw = cookies.get(APPLE_USER_COOKIE)?.value
  if (!raw) {
    return undefined
  }
  cookies.set(APPLE_USER_COOKIE, "", { ...base, maxAge: 0 })
  try {
    const { firstName, lastName } = JSON.parse(raw) as { firstName?: string; lastName?: string }
    return JSON.stringify({ name: { firstName, lastName } })
  } catch {
    return undefined
  }
}

export type PendingSocialLink = {
  provider: SocialProvider
  email: string
  authIdentityId: string
  code: string
  returnTo: string
}

export async function setPendingSocialLink(value: PendingSocialLink) {
  const cookies = await nextCookies()
  cookies.set(LINK_COOKIE, JSON.stringify(value), { ...base, maxAge: 60 * 60 })
}

export async function getPendingSocialLink(): Promise<PendingSocialLink | null> {
  const cookies = await nextCookies()
  const raw = cookies.get(LINK_COOKIE)?.value
  if (!raw) {
    return null
  }
  try {
    const p = JSON.parse(raw) as Partial<PendingSocialLink>
    if (
      isSocialProvider(p.provider) &&
      typeof p.email === "string" &&
      typeof p.authIdentityId === "string" &&
      typeof p.code === "string" &&
      typeof p.returnTo === "string"
    ) {
      return p as PendingSocialLink
    }
  } catch {
    // fall through
  }
  return null
}

export async function clearPendingSocialLink() {
  const cookies = await nextCookies()
  cookies.set(LINK_COOKIE, "", { ...base, maxAge: 0 })
}

/** Which buttons to show. Any failure means none: the email form always works. */
export async function fetchEnabledSocialProviders(): Promise<SocialProviderFlags> {
  try {
    const { providers } = await sdk.client.fetch<{ providers: Partial<SocialProviderFlags> }>(
      "/store/auth-providers",
      { method: "GET", next: { revalidate: 60 } }
    )
    return { google: providers?.google === true, apple: providers?.apple === true }
  } catch {
    return NO_SOCIAL_PROVIDERS
  }
}

/** Starts the provider flow on the backend and returns the provider's authorize URL + our state key. */
export async function beginProviderFlow(provider: SocialProvider): Promise<{ location: string; state: string } | null> {
  try {
    const res = await withShopperIp(() =>
      sdk.client.fetch<{ location?: string }>(`/auth/customer/${provider}`, { method: "POST", body: {} })
    )
    if (!res.location) {
      return null
    }
    const state = new URL(res.location).searchParams.get("state")
    return state ? { location: res.location, state } : null
  } catch {
    return null
  }
}

/** The provider callback on the backend: returns a token (maybe without a customer yet) or null. */
export async function exchangeProviderCallback(
  provider: SocialProvider,
  params: { code: string; state: string; user?: string }
): Promise<string | null> {
  try {
    // The name (Apple, first consent only) goes in a POST body so it never appears in a URL or a log line.
    const res = params.user
      ? await withShopperIp(() =>
          sdk.client.fetch<{ token?: string }>(`/auth/customer/${provider}/callback`, {
            method: "POST",
            body: { code: params.code, state: params.state, user: params.user },
          })
        )
      : await withShopperIp(() =>
          sdk.client.fetch<{ token?: string }>(`/auth/customer/${provider}/callback`, {
            method: "GET",
            query: { code: params.code, state: params.state },
          })
        )
    return typeof res.token === "string" ? res.token : null
  } catch {
    return null
  }
}

export type CompleteResult =
  | { status: "signed_in"; needs_refresh: boolean; created: boolean }
  | { status: "link_required"; provider: SocialProvider; email: string; auth_identity_id: string; code: string }
  | { status: "conflict" }
  | { status: "rejected" }

export async function completeSocialToken(token: string, intent: "sign_in" | "connect"): Promise<CompleteResult | null> {
  try {
    return await withShopperIp(() =>
      sdk.client.fetch<CompleteResult>("/store/social-auth/complete", {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: { intent },
      })
    )
  } catch {
    return null
  }
}

export async function refreshCustomerToken(token: string): Promise<string | null> {
  try {
    const res = await sdk.client.fetch<{ token?: string }>("/auth/token/refresh", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    })
    return typeof res.token === "string" ? res.token : null
  } catch {
    return null
  }
}

/** Reads the JWT payload (no verification: the token just came from the backend over our own call). */
export function tokenHasActor(token: string): boolean {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as {
      actor_id?: string
    }
    return Boolean(payload.actor_id)
  } catch {
    return false
  }
}

export type LinkOutcome = "linked" | "mismatch" | "already_linked" | "expired"

export async function linkPendingIdentity(
  customerToken: string,
  pending: Pick<PendingSocialLink, "authIdentityId" | "code">
): Promise<LinkOutcome> {
  try {
    await withShopperIp(() =>
      sdk.client.fetch("/store/social-auth/link", {
        method: "POST",
        headers: { authorization: `Bearer ${customerToken}` },
        body: { auth_identity_id: pending.authIdentityId, code: pending.code },
      })
    )
    return "linked"
  } catch (error) {
    const message = (error as Error).message ?? ""
    if (message.includes("different email")) return "mismatch"
    if (message.includes("already linked")) return "already_linked"
    return "expired"
  }
}

/**
 * After a successful password sign-in: if this browser holds a pending social identity (the shopper
 * was told "sign in with your password to add Google"), attach it now. Never throws; the shopper is
 * signed in either way.
 */
export async function finishPendingSocialLink(customerToken: string): Promise<LinkOutcome | null> {
  const pending = await getPendingSocialLink()
  if (!pending) {
    return null
  }
  await clearPendingSocialLink()
  return linkPendingIdentity(customerToken, pending)
}
