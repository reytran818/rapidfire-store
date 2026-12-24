/**
 * What a failed /api/shell read means for the bag copy kept in localStorage.
 *
 * Until the shell answers, the page shows that copy so nothing moves. A failed read does not prove the copy is still
 * this browser's bag: the shopper may have signed out in another tab, or the cart cookie may be gone. So the copy stays
 * on screen only while the failure is the first one of a page that was just opened (offline start, a 503 blip) AND a
 * hint cookie written by an earlier successful read is still there (`rf_si` signed in, `rf_bag` a bag existed): cleared
 * cookies or a sign-out in another tab remove them, so the copy then stays hidden. A
 * failure on any later read (a refresh, a move to or from a session page) or a second failure in a row hides it until
 * a read succeeds. This protects a shared device; it never changes what the server holds.
 */
export type ShellFailureState = { failures: number }

export const NO_FAILURES: ShellFailureState = { failures: 0 }

export const BAG_HINT = "rf_bag"

/** True when `document.cookie` still carries a hint that this browser had a bag or a sign-in (the real cart cookie is httpOnly). */
export function bagHintPresent(cookie: string): boolean {
  return /(?:^|; )(?:rf_si|rf_bag)=1(?:;|$)/.test(cookie)
}

/** Cookie strings that expire both hints. Sign-out runs these so a failed shell read afterwards cannot leave a hint behind. */
export function expiredHintCookies(secure: boolean): string[] {
  const attrs = `; Max-Age=0; Path=/; SameSite=Lax${secure ? "; Secure" : ""}`
  return [`${BAG_HINT}=${attrs}`, `rf_si=${attrs}`]
}

/** Expire `rf_si` and `rf_bag` in this browser (sign-out). Never throws. */
export function clearShellHints() {
  try {
    for (const c of expiredHintCookies(window.location.protocol === "https:")) document.cookie = c
    document.documentElement.removeAttribute("data-signed-in")
  } catch {}
}

export function afterShellFailure(
  prev: ShellFailureState,
  firstLoadOfPage: boolean,
  hintPresent: boolean,
): { next: ShellFailureState; unverified: boolean } {
  const failures = prev.failures + 1
  return { next: { failures }, unverified: !firstLoadOfPage || failures >= 2 || !hintPresent }
}
