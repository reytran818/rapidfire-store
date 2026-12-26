// Shared (client and server) pieces of the Google / Apple sign-in. No secrets, no server imports.

export const SOCIAL_PROVIDERS = ["google", "apple"] as const
export type SocialProvider = (typeof SOCIAL_PROVIDERS)[number]

export const SOCIAL_LABELS: Record<SocialProvider, string> = {
  google: "Google",
  apple: "Apple",
}

export function isSocialProvider(value: unknown): value is SocialProvider {
  return typeof value === "string" && (SOCIAL_PROVIDERS as readonly string[]).includes(value)
}

export type SocialProviderFlags = Record<SocialProvider, boolean>

export const NO_SOCIAL_PROVIDERS: SocialProviderFlags = { google: false, apple: false }

/** Error codes the callback puts in ?social_error= and what the shopper reads. */
export const SOCIAL_ERRORS: Record<string, string> = {
  cancelled: "Sign-in was cancelled. Nothing was changed.",
  expired: "That sign-in took too long or was opened in a different browser. Please try again.",
  failed: "We could not complete that sign-in. Please try again, or use your email and password.",
  unavailable: "That sign-in method is not available right now.",
  no_email: "That account did not share a verified email address, so we could not sign you in.",
  conflict: "More than one account matches that email. Please contact support so we can sort it out.",
  mismatch: "That sign-in uses a different email address than this account, so it cannot be connected.",
  already_linked: "That sign-in is already connected to an account.",
  signin_required: "Sign in to your account first, then connect it.",
}

export function socialErrorMessage(code: string | null | undefined): string | null {
  if (!code) {
    return null
  }
  return SOCIAL_ERRORS[code] ?? SOCIAL_ERRORS.failed
}

/**
 * Where to land after sign-in: a same-site path only. Anything else (an absolute URL, //host,
 * a backslash trick, a path outside the country prefix) falls back to the account page.
 */
export function safeReturnTo(raw: string | null | undefined, countryCode: string): string {
  const fallback = `/${countryCode}/account`
  if (!raw || typeof raw !== "string" || raw.length > 500) {
    return fallback
  }
  let decoded = raw
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return fallback
  }
  if (
    !decoded.startsWith("/") ||
    // At the start, in "https://" and in "/us/..//host": a browser drops the "..", and what is left names another site.
    decoded.includes("//") ||
    decoded.includes("\\") ||
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u001f]/.test(decoded)
  ) {
    return fallback
  }
  // Never bounce back into the auth routes themselves.
  if (decoded.startsWith(`/${countryCode}/account/auth/`)) {
    return fallback
  }
  return decoded.startsWith(`/${countryCode}/`) || decoded === `/${countryCode}` ? decoded : fallback
}

export type SignInMethodsView = {
  has_password: boolean
  providers: Array<{
    provider: SocialProvider
    email: string | null
    private_relay: boolean
    can_unlink: boolean
  }>
}

/**
 * Apple posts the name only on the first consent, as JSON in the `user` form field. Returns just the
 * (cleaned, 60 character) first and last name; the email in that field is never used.
 */
export function parseAppleUserName(raw: unknown): { firstName?: string; lastName?: string } {
  if (typeof raw !== "string" || !raw || raw.length > 2000) {
    return {}
  }
  try {
    const name = (JSON.parse(raw) as { name?: { firstName?: unknown; lastName?: unknown } }).name
    const clean = (value: unknown) =>
      typeof value === "string"
        ? // eslint-disable-next-line no-control-regex
          value.replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 60) || undefined
        : undefined
    return { firstName: clean(name?.firstName), lastName: clean(name?.lastName) }
  } catch {
    return {}
  }
}
