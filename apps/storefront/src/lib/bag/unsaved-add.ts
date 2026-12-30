/**
 * The very first add of a visit creates the cart on the server, and the browser learns its id only from the answer of that
 * action (the cart cookie is set in the answer). A page that is left before the answer arrives (a reload, a typed address)
 * ends the request, so the server may have made the cart and the line while this browser never got the cookie: the next
 * page shows an empty cart and the add is gone without a word (QA F8, 3 of about 12 reloads 2.5 s after the first add on a
 * throttled phone).
 *
 * Two things, both only while a first add is still being saved: browsers that can ask (desktop) ask before leaving, and every
 * browser leaves a note in the tab's memory (sessionStorage, never sent anywhere), so the page that comes next can say
 * plainly that the last add could not be confirmed when the cart it finds is empty.
 */
const KEY = "rf-add"
/** A note older than this belongs to an earlier visit, not to the page that was just left. */
const FRESH_MS = 5 * 60_000

export const LOST_ADD_MESSAGE =
  "Last add may not be saved. Check your cart."

const memory = () => {
  try { return window.sessionStorage } catch { return null }
}

/** On: a first add is being saved. Off: its answer arrived (or it was refused). */
export const setFirstAddNote = (on: boolean) => {
  try {
    if (on) memory()?.setItem(KEY, "" + Date.now())
    else memory()?.removeItem(KEY)
  } catch { /* the question before leaving still works */ }
}

/**
 * Read once per page load: true when the page before this one was left while a first add was being saved and this browser's
 * cart is empty. The note is removed either way, so it never says anything twice.
 */
export function takeLostFirstAdd({ hasLines, now = Date.now() }: { hasLines: unknown; now?: number }): boolean {
  try {
    const store = memory()
    const at = Number(store?.getItem(KEY) ?? NaN)
    store?.removeItem(KEY)
    return !hasLines && now - at <= FRESH_MS
  } catch { return false }
}

/** `beforeunload` handler: the browser shows its own "Leave site?" question. */
export const askBeforeLeaving = (event: Event) => event.preventDefault()
