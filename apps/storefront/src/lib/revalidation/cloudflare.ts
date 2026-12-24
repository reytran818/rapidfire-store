import type { CatalogPlan } from "./catalog"
import type { CatalogEdgePurge } from "./edge"

/**
 * Cloudflare edge purge for the public catalog HTML (docs/edge-caching.md).
 *
 * Called by POST /api/revalidate after the origin's own caches were expired, so the edge refetches fresh pages. The
 * backend's delivery queue is what makes this robust: it persists the change before returning to the commerce event,
 * batches and debounces it, and retries the whole (idempotent) request when this adapter throws, so a Cloudflare outage
 * never blocks a price or stock change.
 *
 * Off unless CLOUDFLARE_ZONE_ID and CLOUDFLARE_PURGE_TOKEN are both set (logged once). Only concrete public catalog
 * URLs of this store are ever sent, 30 per request (Cloudflare's limit): never "purge everything", never a private
 * route, never a prefix. The token needs the single permission Zone > Cache Purge > Purge on this one zone.
 * Neither the token nor a URL is ever logged.
 */
export type CloudflareConfig = { zoneId: string; token: string; origin: string; countries: string[] }

/** What the dynamic route patterns expand to. */
export type CatalogTargets = { productHandles: string[]; categoryHandles: string[]; brandSlugs: string[] }

export type PurgeDeps = {
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  targets?: (country: string) => Promise<CatalogTargets>
  log?: (message: string) => void
}

const BATCH = 30
const ATTEMPTS = 3
const TIMEOUT_MS = 5000

export function cloudflareConfig(env: Record<string, string | undefined> = process.env): CloudflareConfig | null {
  const zoneId = (env.CLOUDFLARE_ZONE_ID ?? "").trim()
  const token = (env.CLOUDFLARE_PURGE_TOKEN ?? "").trim()
  if (!zoneId || !token) return null
  if (!/^[a-f0-9]{32}$/i.test(zoneId) || token.length < 20) return null
  let origin: string
  try {
    const url = new URL(env.NEXT_PUBLIC_BASE_URL ?? "")
    if (url.protocol !== "https:") return null
    origin = url.origin
  } catch {
    return null
  }
  const countries = (env.CLOUDFLARE_PURGE_COUNTRIES ?? "us")
    .split(",")
    .map((c) => c.trim().toLowerCase())
    .filter((c) => /^[a-z]{2}$/.test(c))
  return countries.length ? { zoneId, token, origin, countries } : null
}

const enc = encodeURIComponent

/**
 * The concrete URLs behind a revalidation plan. Private patterns (search) are dropped; a dynamic segment that the
 * plan did not name (a full sweep) expands to every product, category or brand in the catalog.
 */
export async function expandPlan(plan: CatalogPlan, config: Pick<CloudflareConfig, "origin" | "countries">, targets?: PurgeDeps["targets"]): Promise<string[]> {
  const urls = new Set<string>()
  for (const country of config.countries) {
    let cached: CatalogTargets | null = null
    const catalog = async () => (cached ??= targets ? await targets(country) : { productHandles: [], categoryHandles: [], brandSlugs: [] })
    for (const pattern of plan.paths) {
      if (pattern === "/sitemap.xml") {
        urls.add(`${config.origin}/sitemap.xml`)
        continue
      }
      if (pattern.startsWith("/api/product-detail/")) {
        const rest = pattern.slice("/api/product-detail/".length)
        const handles = rest === "[handle]" ? (await catalog()).productHandles : [rest]
        for (const h of handles) urls.add(`${config.origin}/api/product-detail/${enc(h)}?cc=${country}`)
        continue
      }
      if (!pattern.startsWith("/[countryCode]")) continue
      const path = pattern.replace("[countryCode]", country)
      if (/^\/[a-z]{2}\/search(\/|$)/.test(path) || /\/(account|cart|checkout|order|octopay|verify-account|email|unsubscribe)(\/|$)/.test(path)) continue
      if (path.includes("[tier]")) continue // a tier is a query now (?tier=), not a page of its own
      const dynamic = /\[(?:\.\.\.)?(handle|slug|category)\]/.exec(path)
      if (!dynamic) {
        urls.add(`${config.origin}${path}`)
        continue
      }
      const t = await catalog()
      const list = path.includes("/products/") ? t.productHandles : path.includes("/categories/") ? t.categoryHandles : t.brandSlugs
      for (const value of list) urls.add(`${config.origin}${path.replace(/\[(?:\.\.\.)?\w+\]/, enc(value))}`)
    }
  }
  return Array.from(urls)
}

async function purgeBatch(config: CloudflareConfig, files: string[], deps: Required<Pick<PurgeDeps, "fetchImpl" | "sleep">>): Promise<void> {
  let lastStatus = 0
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (attempt > 0) await deps.sleep(250 * 2 ** (attempt - 1))
    try {
      const res = await deps.fetchImpl(`https://api.cloudflare.com/client/v4/zones/${config.zoneId}/purge_cache`, {
        method: "POST",
        headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ files }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: "no-store",
      })
      if (res.ok) return
      lastStatus = res.status
      // A wrong zone or token will not get better by waiting: fail at once. Rate limits and server errors are retried.
      if (res.status !== 429 && res.status < 500) break
    } catch {
      lastStatus = 0
    }
  }
  throw new Error(`Edge purge failed (status ${lastStatus || "network"})`)
}

let warned = false
const defaultLog = (message: string) => console.warn(message)

/** The adapter for `purgeCatalogEdge`, or undefined (and one log line) when Cloudflare is not configured. */
export function createCloudflarePurge(env: Record<string, string | undefined> = process.env, deps: PurgeDeps = {}): CatalogEdgePurge | undefined {
  const log = deps.log ?? defaultLog
  const config = cloudflareConfig(env)
  if (!config) {
    if (!warned) {
      warned = true
      log("[edge-purge] off: set CLOUDFLARE_ZONE_ID, CLOUDFLARE_PURGE_TOKEN and an https NEXT_PUBLIC_BASE_URL to purge the Cloudflare cache")
    }
    return undefined
  }
  const fetchImpl = deps.fetchImpl ?? fetch
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  return async (plan) => {
    const files = await expandPlan(plan, config, deps.targets)
    try {
      for (let i = 0; i < files.length; i += BATCH) await purgeBatch(config, files.slice(i, i + BATCH), { fetchImpl, sleep })
    } catch (error) {
      // Staff must see a lost purge: until the backend queue retries it, an old copy can stay at the edge for at most
      // s-maxage + stale-while-revalidate (6 minutes). Status and counts only, never the token or a URL.
      log(`[edge-purge] FAILED: ${(error as Error).message}; ${files.length} URL(s) not purged, retrying through the delivery queue (old copies live at most 6 minutes)`)
      throw error
    }
    log(`[edge-purge] purged ${files.length} URL(s)`)
  }
}

/** Test hook: the "off" line is logged once per process. */
export const resetEdgePurgeWarning = () => {
  warned = false
}
