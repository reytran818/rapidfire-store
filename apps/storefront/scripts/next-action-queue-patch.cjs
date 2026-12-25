"use strict"

/**
 * Build-time fix for a server action that Next 15.5.31 never runs.
 *
 * The app router runs server actions and navigations one at a time from a linked list (`pending`, `last`). A navigation
 * does not wait: it takes the place of the action that is running. When nothing was queued behind that action, `last`
 * keeps pointing at it, so the next action dispatched while the navigation is still loading is hung onto an entry that is
 * no longer in the list. It is never sent and its promise never settles. In this store that action is the cart's settle
 * read, and every later cart write waits for it: a shopper who tapped "Checkout" while the cart was still talking to the
 * server got an address step whose button said "Loading..." for ever (14 of 32 quick taps at 200 ms from the server).
 *
 * The patch is the line Next itself added in vercel/next.js#95391 (Next 16): the navigation becomes `last` when it
 * replaces the last entry. Nothing else changes. See DECISIONS.md "A page change never loses the next cart save" and
 * docs/tech-debt.md.
 */

const ANCHOR = /newAction\.next = actionQueue\.pending\.next;/g
const MARKER = "/* rf: the navigation is the end of the queue now */"

/** Returns the patched source. Throws when the anchor is not found exactly once, so a Next upgrade fails the build. */
function patchActionQueue(source) {
  if (source.includes(MARKER)) return source
  const matches = source.match(ANCHOR) || []
  if (matches.length !== 1 || /actionQueue\.last === actionQueue\.pending/.test(source)) {
    throw new Error(
      `next-action-queue-patch: expected the unfixed queue of Next 15.5, found ${matches.length} place(s) to patch. ` +
        "Next changed: check whether vercel/next.js#95391 is in this version (then remove the patch) or update it."
    )
  }
  return source.replace(ANCHOR, (line) => `${line} ${MARKER} if (actionQueue.last === actionQueue.pending) actionQueue.last = newAction;`)
}

/** The app router's queue as Next ships it for the browser (CommonJS and ES module builds). */
const ACTION_QUEUE = /[\\/]next[\\/]dist[\\/](?:esm[\\/])?client[\\/]components[\\/]app-router-instance\.js$/

module.exports = { patchActionQueue, ACTION_QUEUE, MARKER }
