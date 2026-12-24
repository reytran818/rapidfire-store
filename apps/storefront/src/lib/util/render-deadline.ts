import { cache } from "react"
import { attemptTimeout, FETCH_FLOOR_MS, RENDER_BUDGET_MS } from "@lib/util/request-budget"

/**
 * The render's deadline: RENDER_BUDGET_MS after the first backend read of this request. React `cache` scopes it to one
 * server render, so the page, its metadata, the shared layout, the header and the footer all draw on the same budget.
 * Outside a render (a route handler, a server action) every call starts its own budget.
 */
const renderStart = cache(() => ({ at: Date.now() }))

export function renderDeadline(): number {
  return renderStart().at + RENDER_BUDGET_MS
}

/** Longest single backend read inside a render (a retry needs room within the budget). */
export const CATALOG_FETCH_MAX_MS = 8_000

/** Time one backend read may still take in this render: CATALOG_FETCH_MAX_MS at most, never past the deadline. */
export function renderBoundMs(now: number = Date.now()): number {
  return Math.max(FETCH_FLOOR_MS, attemptTimeout(CATALOG_FETCH_MAX_MS, renderDeadline(), now))
}

/**
 * A signal that ends a backend read at the render deadline (never later than CATALOG_FETCH_MAX_MS, never shorter than
 * FETCH_FLOOR_MS), combined with the caller's own signal when there is one.
 */
export function renderBoundSignal(signal?: AbortSignal | null, now: number = Date.now()): AbortSignal {
  const ms = renderBoundMs(now)
  const timeout = AbortSignal.timeout(ms)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}
