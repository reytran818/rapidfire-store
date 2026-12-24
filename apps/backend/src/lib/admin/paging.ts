// Paging for admin list routes. Every admin list returns a page plus the total count, so a screen can
// show "more" instead of silently dropping rows. Values from the query string are clamped, never trusted.

export type PageRequest = { limit: number; offset: number }

const whole = (value: unknown): number | null => {
  const first = Array.isArray(value) ? value[0] : value
  if (first === undefined || first === null || first === "") return null
  const n = Number(first)
  return Number.isFinite(n) ? Math.floor(n) : null
}

// No list holds a million rows; a larger offset is junk and must never reach SQL (1e21 is not a valid bigint).
export const MAX_OFFSET = 1_000_000

export function pageFromQuery(query: Record<string, unknown>, opts: { defaultLimit: number; maxLimit: number }): PageRequest {
  const requested = whole(query.limit)
  const limit = requested === null || requested < 1 ? opts.defaultLimit : Math.min(requested, opts.maxLimit)
  const offset = whole(query.offset)
  return { limit, offset: offset === null || offset < 0 ? 0 : Math.min(offset, MAX_OFFSET) }
}

// Reads every row by batches. Use it only where a route needs the whole set (for example to count or to sort
// before paging); the batch size keeps each database call bounded. Callers must pass a stable order.
export async function loadAll<T>(fetchPage: (skip: number, take: number) => Promise<T[]>, batch = 500): Promise<T[]> {
  const out: T[] = []
  for (let skip = 0; ; skip += batch) {
    const rows = await fetchPage(skip, batch)
    out.push(...rows)
    if (rows.length < batch) return out
  }
}

// When an action (approve, fulfil, delete ...) empties the page staff are on, the rows that remain are on an
// earlier page. Returns the offset to move to, or null when the current page is fine (it has rows, or is the first).
// `count` is the total the server reported for the page that came back empty; an unknown or zero count means page 1.
export function offsetAfterEmptyPage(offset: number, rowsOnPage: number, count: number | undefined, pageSize: number): number | null {
  if (offset <= 0 || rowsOnPage > 0) return null
  const pages = Math.ceil((count ?? 0) / pageSize)
  const last = Math.max(0, (pages - 1) * pageSize)
  return Math.min(last, Math.max(0, offset - pageSize))
}
