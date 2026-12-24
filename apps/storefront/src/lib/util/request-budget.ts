/**
 * One time budget for a catalog request: middleware plus server render must fit the host's limit.
 *
 * The limit: the repository sets none (no vercel.json, no `maxDuration` export) and the hosted preview's built
 * function configs (`.vc-config.json` of the product, category and brand functions) carry no `maxDuration`, so the
 * platform default applies; it could not be read or verified from the build machine. What was observed: the preview
 * kept failing first visits open for up to 25 s before the platform answered (QA 2026-12-08), so 25 s is the limit
 * this budget is sized for. Arithmetic:
 *
 *   middleware  3 s (region lookup + catalog address check, one shared deadline)
 * + render     20 s (every backend read of the page, its metadata, layout, header and footer, one shared deadline)
 * + margin      2 s (one fetch floor past the deadline, the error page or the response itself)
 * = 25 s
 *
 * If the real limit is shorter, the platform cuts the function and its error route serves the branded static /500
 * (pages/500.tsx), never a stored page. Sized on a loaded lane machine: a 6 s render budget turned slow but working
 * cold renders (a single region read took about 5 s) into error pages.
 *
 * Edge-safe: no React, no Node APIs (the middleware imports it).
 */

export const FUNCTION_LIMIT_MS = 25_000
export const MIDDLEWARE_BUDGET_MS = 3_000
export const RENDER_BUDGET_MS = 20_000
/** The shortest time a read is still given once the deadline is near (a data-cache hit answers well within it). */
export const FETCH_FLOOR_MS = 250
export const RESPONSE_MARGIN_MS = FUNCTION_LIMIT_MS - MIDDLEWARE_BUDGET_MS - RENDER_BUDGET_MS

/**
 * Time limit of one attempt: its own cap, never past the deadline. 0 or less means "no time left, do not start".
 */
export function attemptTimeout(capMs: number, deadline: number | undefined, now: number = Date.now()): number {
  if (deadline === undefined) return capMs
  return Math.min(capMs, deadline - now)
}
