// Two roles are route allow-lists, not permission sets: `integration` (the reporting catalogue and totals contract) and
// `content` (a read-only role for post writers: catalogue facts, lab honesty signals, stock and the compliance check).
// Neither can write anything. The shared gate restricts core field projections through read-projections.ts.
// The extra query checks here exclude raw lab profiles (see queryReadsStrainProfile).

export const ALLOW_LIST_ROLES = ["integration", "content"] as const
export type AllowListRole = (typeof ALLOW_LIST_ROLES)[number]

export function isAllowListRole(role: unknown): role is AllowListRole {
  return typeof role === "string" && (ALLOW_LIST_ROLES as readonly string[]).includes(role)
}

const INTEGRATION_READS = new Set([
  // The caller's own record only (owner decision 2026-12-04, staff self-read).
  "/admin/users/me",
  "/admin/staff/me",
  "/admin/products",
  "/admin/stock-locations",
  "/admin/regions",
  "/admin/price-lists",
  "/admin/reporting-bridge/totals",
])

// ":id" = exactly one segment made of letters, digits, "_" and "-" (no dots, no escapes: "/admin/products/../orders"
// can never match). Everything else must match literally.
const CONTENT_READS: readonly string[] = [
  "/admin/users/me",
  "/admin/staff/me",
  // The store record only (owner question 75): name, currencies, default ids; no metadata (stripped by the gate).
  "/admin/stores",
  "/admin/stores/:id",
  // The read-only content feed: dates for "new", sellable stock per size, image alt text, honest lab signals.
  "/admin/content/products",
  "/admin/content/products/:id",
  // The catalogue report. Lab facts come through the feed (honesty signals, no raw numbers or staff identity).
  "/admin/catalog-health",
  // Sellable stock per size, and the low-stock list.
  "/admin/inventory-ops/products/:id/stock",
  "/admin/inventory-ops/low-stock",
  // No deals or pricing rules (drafts and OFF settings are unapproved offers: owner question AG1) and no raw product
  // read (it returns drafts, unreviewed generated copy and metadata): the content feed is the only product source.
]

const CONTENT_POSTS: readonly string[] = [
  // A dry run: it screens text and reads one product's facts; it writes nothing.
  "/admin/content/compliance-check",
]

const SEGMENT = /^[A-Za-z0-9_-]+$/

function matches(pattern: string, path: string): boolean {
  const want = pattern.split("/")
  const got = path.split("/")
  if (want.length !== got.length) return false
  return want.every((part, i) => (part === ":id" ? SEGMENT.test(got[i]) : part === got[i]))
}

/**
 * True when the query string asks for the raw strain profile (lab numbers, the old import's placeholder zeros and the
 * unverified potency level). The Medusa admin product read applies none of the store's public-field filter, so a raw
 * `fields=*strain_profile` would let a caller quote a potency that was never entered. The honest, signal-carrying copy
 * of that data is /admin/lab-data/products (coa_backed, placeholder_potency) and /admin/content/products.
 * Matched on the decoded, lower-cased query so `%2Astrain_profile`, `+strain_profile.thc_percentage` and `Strain_Profile`
 * are all caught; a stray "strain" in any parameter is refused too, which is the safe direction.
 */
export function queryReadsStrainProfile(query: string): boolean {
  let decoded = query
  for (let i = 0; i < 3; i++) {
    try {
      const next = decodeURIComponent(decoded.replace(/\+/g, " "))
      if (next === decoded) break
      decoded = next
    } catch {
      // A malformed escape cannot hide the word: keep checking the raw text too.
      break
    }
  }
  return /strain/i.test(query) || /strain/i.test(decoded)
}

const PRODUCT_READ = /^\/admin\/products(\/[A-Za-z0-9_-]+)?$/

/** `url` is the request URL as received (path and optional query string). */
export function allowListCanRequest(role: AllowListRole, method: string, url: string): boolean {
  const qm = url.indexOf("?")
  const path = qm === -1 ? url : url.slice(0, qm)
  const query = qm === -1 ? "" : url.slice(qm + 1)
  if (role === "integration") {
    if (method !== "GET" || !INTEGRATION_READS.has(path)) return false
    return !(path === "/admin/products" && queryReadsStrainProfile(query))
  }
  if (method === "GET") {
    if (!CONTENT_READS.some((pattern) => matches(pattern, path))) return false
    return !(PRODUCT_READ.test(path) && queryReadsStrainProfile(query))
  }
  if (method === "POST") return CONTENT_POSTS.includes(path)
  return false
}
