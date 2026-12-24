// "New" is a dated window, not a fixed count: a product is new when its listing date (`listedAt`: first publish, else creation) is within the window and
// has something to buy. Pure; the catalog (server) and every surface that counts New read this one rule.

export const NEW_PRODUCT_WINDOW_DAYS = 30

const MAX_WINDOW_DAYS = 365
const DAY_MS = 24 * 60 * 60 * 1000

/** Reads the `NEW_PRODUCT_WINDOW_DAYS` setting; anything that is not a whole number of days 1 to 365 means the default. */
export const newWindowDaysFromEnv = (raw: string | undefined): number => {
  const n = Number(raw)
  return Number.isInteger(n) && n >= 1 && n <= MAX_WINDOW_DAYS ? n : NEW_PRODUCT_WINDOW_DAYS
}

/**
 * The date a product counts as new from: the first publish date the server stamped in `metadata.published_at`
 * (a product drafted long ago and published today is new today), else its creation date. A stored value that is
 * not a date is ignored. Returns "" when neither date is usable.
 */
export const listedAt = (input: { createdAt: string | null | undefined; publishedAt: unknown }): string => {
  if (typeof input.publishedAt === "string" && Number.isFinite(Date.parse(input.publishedAt))) return input.publishedAt
  return input.createdAt ? String(input.createdAt) : ""
}

export const isNewProduct = (input: {
  listedAt: string
  soldOut: boolean
  now: number
  windowDays: number
}): boolean => {
  if (input.soldOut || input.windowDays <= 0) return false
  const listed = Date.parse(input.listedAt)
  if (!Number.isFinite(listed)) return false
  return input.now - listed <= input.windowDays * DAY_MS
}

const storeDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
})

/**
 * The default catalog order ("Newest"): products listed on a later store day (America/Los_Angeles) first; within one
 * day featured products first, then title A to Z. Comparing whole days, not milliseconds, matters because an import
 * creates hundreds of products seconds apart in title order, which would otherwise read Z to A. Undated products
 * come last. Returns a new array.
 */
export const sortNewestFirst = <T extends { title: string; listedAt: string; featured?: boolean }>(items: T[]): T[] =>
  items
    .map((item) => {
      const t = Date.parse(item.listedAt)
      return { item, day: Number.isFinite(t) ? storeDay.format(t) : "" }
    })
    .sort(
      (a, b) =>
        b.day.localeCompare(a.day) ||
        Number(!!b.item.featured) - Number(!!a.item.featured) ||
        a.item.title.localeCompare(b.item.title)
    )
    .map((entry) => entry.item)
