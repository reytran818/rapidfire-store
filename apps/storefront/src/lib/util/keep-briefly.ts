import { unstable_cache } from "next/cache"

/**
 * How long a page rendered with a degraded part (a listing the server could not read, a product page rail that ran
 * out of time) is kept before Next renders it again (the routes' own lifetime is 300 s). The shortest revalidate of a
 * render wins, and an `unstable_cache` call carries its own into the render.
 */
export const DEGRADED_REVALIDATE_S = 15

/**
 * A failure streak of one reason ends after this long without a call (longer than the routes' 300 s, so a failure that
 * persists while pages keep their normal lifetime still counts as one streak).
 */
export const KEEP_BRIEFLY_QUIET_MS = 6 * 60_000
/** A bounded reason (a decoration: deals, reviews, testimonials, rails, hero summary) stops shortening after this long. */
export const KEEP_BRIEFLY_LIMIT_MS = 10 * 60_000

type Streak = { first: number; last: number; stopped: boolean }
const streaks = new Map<string, Streak>()

export function resetKeepBriefly(): void {
  streaks.clear()
}

/**
 * Keep the current render only DEGRADED_REVALIDATE_S. Never fails. Logs one line per process when a reason starts
 * failing (review speed-catalog-pages-fix1 finding 5), so a decoration read that keeps failing is visible. A `bounded`
 * reason that has failed for KEEP_BRIEFLY_LIMIT_MS stops shortening renders (one more log line): every page then keeps
 * its normal lifetime with the fallback, instead of every catalog page regenerating every 15 s until someone notices.
 * The listing itself is not bounded. Reasons are a small fixed set, so the map stays small.
 */
export const keepBriefly = (reason = "listing", opts: { bounded?: boolean } = {}, now = Date.now()): Promise<unknown> => {
  let streak = streaks.get(reason)
  if (!streak || now - streak.last > KEEP_BRIEFLY_QUIET_MS) {
    streak = { first: now, last: now, stopped: false }
    streaks.set(reason, streak)
    console.warn(`[catalog] ${reason} could not be read; renders using the fallback are kept ${DEGRADED_REVALIDATE_S} s`)
  }
  streak.last = now
  if (opts.bounded && now - streak.first > KEEP_BRIEFLY_LIMIT_MS) {
    if (!streak.stopped) {
      streak.stopped = true
      console.warn(`[catalog] ${reason} has failed for over ${KEEP_BRIEFLY_LIMIT_MS / 60_000} minutes; renders keep their normal lifetime until it recovers`)
    }
    return Promise.resolve(false)
  }
  return unstable_cache(async () => true, ["catalog-listing-degraded"], { revalidate: DEGRADED_REVALIDATE_S })().catch(() => true)
}
