// Sign out for the two staff screens Medusa's own menu does not reach (the pending page and the note under the sign-in
// form). The page moves on only after the server confirmed the session is gone: a failed or refused DELETE would
// otherwise leave a live session behind a sign-in screen, and reopening the admin would still be signed in.

export const SIGN_OUT_FAILED = "Sign out did not finish. Check your connection and try again."

type SdkLike = { auth?: { logout?: () => Promise<unknown> } }

/** True only when the session was destroyed: the admin SDK's logout resolved, or DELETE /auth/session answered 2xx. */
export async function signOutStaff(): Promise<boolean> {
  const sdk = (window as unknown as { __sdk?: SdkLike }).__sdk
  try {
    if (sdk?.auth?.logout) {
      await sdk.auth.logout()
      return true
    }
    const response = await fetch("/auth/session", { method: "DELETE", credentials: "include" })
    return response.ok
  } catch {
    return false
  }
}

/** Full page load to `url` (or a reload with no url), so no signed-in state survives in memory. */
export function leavePage(url?: string): void {
  if (url) window.location.assign(url)
  else window.location.reload()
}
