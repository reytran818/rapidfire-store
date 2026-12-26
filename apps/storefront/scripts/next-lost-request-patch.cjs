"use strict"

/**
 * Build-time fix for a page load nobody asked for.
 *
 * When a request of the app router gets no answer, Next 15.5.31 lets the browser load the page instead: a page change loads
 * where it was going, a refresh loads the page the shopper is on. Safari ends every running request the moment a page is
 * being left, refuses every new one, and tells the page only when the next one is there (`pagehide`, which Next waits for).
 * So a shopper who tapped a link that loads a whole page while a refresh was running (a changed quantity, then "Checkout"
 * with the ad pixels on) got that second load instead: they stayed on the page they were leaving.
 *
 * The patch asks again, after 0.25, 0.5, 1, 2 and 4 seconds, before it gives up as Next does. By then the page that was
 * being left is gone, and a short gap in the connection no longer costs a full page load either. Preloads are asked for
 * again too: a tap on a link whose preload is under way waits for that same request. They hold up no page change: Next
 * sends five at a time, but starts a page change at once. A phone that knows it is offline waits for nothing. A failure
 * more than 7 seconds after the first one is the last: on a dead connection each request can take a minute to fail.
 *
 * Next's own repair (vercel/next.js#103253, open on 2026-12-26) listens for `beforeunload`, which no iPhone sends
 * (webkit.org/b/219102). See DECISIONS.md "A page the shopper leaves does not pull them back".
 */

const ANCHOR = /catch \(err\) \{(?=\s*if \(!abortController\.signal\.aborted\) \{)/g
const MARKER = "/* rf: asked again before the browser loads the page */"
const AGAIN = "const { tries = 0, since = Date.now() } = options; if (Date.now() - since < 7000 && err instanceof TypeError && navigator.onLine && !abortController.signal.aborted) { await new Promise((wait) => setTimeout(wait, 250 << tries)); return fetchServerResponse(url, { ...options, tries: tries + 1, since }); }"

/** Returns the patched source. Throws when the anchor is not found exactly once, so a Next upgrade fails the build. */
function patchLostRequest(source) {
  if (source.includes(MARKER)) return source
  const places = (source.match(ANCHOR) || []).length
  if (places !== 1 || !/async function fetchServerResponse\(url, options\)/.test(source)) {
    throw new Error(
      `next-lost-request-patch: expected the request code of Next 15.5, found ${places} place(s) to patch. ` +
        "Next changed: check on an iPhone what it does now when a page is left during a refresh, then update or remove the patch."
    )
  }
  return source.replace(ANCHOR, (start) => `${start} ${MARKER} ${AGAIN}`)
}

/** The app router's page requests as Next ships them for the browser (CommonJS and ES module builds). */
const PAGE_REQUEST = /[\\/]next[\\/]dist[\\/](?:esm[\\/])?client[\\/]components[\\/]router-reducer[\\/]fetch-server-response\.js$/

module.exports = { patchLostRequest, PAGE_REQUEST, MARKER }
