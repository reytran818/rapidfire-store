// Where the site lives and which paths are private. Pure (no server-only imports) so it can be unit tested and
// shared by robots, the sitemap, metadata and JSON-LD.

export const SITE_NAME = "Rapid Fire"
export const SITE_DESCRIPTION =
  "Shop premium flower, vapes, extracts, pre-rolls and edibles from Rapid Fire. Delivered to your door. 21+ only."

/** Public origin, no trailing slash. NEXT_PUBLIC_BASE_URL in production; the local default matches getBaseURL(). */
export function siteOrigin(env: Record<string, string | undefined> = process.env): string {
  return (env.NEXT_PUBLIC_BASE_URL || "https://localhost:8000").trim().replace(/\/+$/, "")
}

/** Region (country) segment used in every storefront URL. */
export function defaultCountry(env: Record<string, string | undefined> = process.env): string {
  const code = (env.NEXT_PUBLIC_DEFAULT_REGION || "us").trim().toLowerCase()
  return /^[a-z]{2}$/.test(code) ? code : "us"
}

/** Absolute URL for a site path ("/us/store"). The path may already carry a query string. */
export function absoluteUrl(path: string, origin: string = siteOrigin()): string {
  const p = path.startsWith("/") ? path : `/${path}`
  return `${origin}${p}`
}

/**
 * Routes that carry or lead to personal state. They are disallowed in robots.txt, marked noindex in their metadata,
 * and sent `X-Robots-Tag: noindex` by next.config.js (the header covers pages other lanes add under them).
 * Each entry is the segment after the country code.
 */
export const PRIVATE_SEGMENTS = ["account", "cart", "checkout", "order", "octopay", "verify-account", "search", "email", "unsubscribe"] as const

/**
 * robots.txt rules for the private segments: the exact page (`$`), anything below it (`/`) and the page with a
 * query string (`?`). A bare prefix would also block `/us/cartridges`, so none is emitted.
 */
export const privatePathPatterns = (): string[] => PRIVATE_SEGMENTS.flatMap((s) => [`/*/${s}$`, `/*/${s}/`, `/*/${s}?`])

