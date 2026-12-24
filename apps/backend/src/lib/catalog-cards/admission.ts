import { clientIpOf, ipDigest } from "../client-ip"
import type { RateLimitStore } from "../rate-limit/store"

/**
 * Who may read the public catalog aggregates (GET /store/catalog-cards, /store/catalog-summary) and how often
 * (review speed-catalog-pages finding 4). Both routes are public (the publishable key is in every page) and each read
 * is heavy, so a single global budget let one visitor empty it for everybody, the storefront's own static renders
 * included (which then degraded their listing). Now:
 *
 * - A caller with a known public address (a browser or script, through nginx, or a public peer) has its own budget
 *   (`perAddress` a minute) and, after that, shares the public budget (`public` a minute) with every other address.
 * - A caller with no public address is the storefront server's own data-cache reads (they carry no shopper address:
 *   CLAUDE.md "Shared rate-limit infrastructure") or another of our own hops. It has its own, larger budget
 *   (`server` a minute) that public callers never draw from, as smart search does for its unattributed loopback bucket.
 *
 * A public caller can only reach the server budget by appearing without an address, which the trusted-proxy rule in
 * lib/client-ip.ts does not allow from a public peer. Budgets are shared via the rate-limit store (Redis when
 * configured; per process otherwise) and fail open like the other read limits.
 */
export type CatalogReadBudget = { perAddress: number; public: number; server: number }

/**
 * Per-address sizes (review speed-catalog-pages-fix1 finding 3): on the hosted preview the storefront reaches the backend
 * from public egress addresses, so its own cold rebuilds count per address. One cold sweep of every listing is at most
 * 4 whole-catalog card pages + 6 categories x 2 pages = 16 card reads (brand pages reuse the whole-catalog read) and
 * about 9 summary reads. The budget carries 4 overlapping sweeps on a catalog twice today's size (cards: ceil(924 / 150)
 * = 7 + 6 x ceil(366 / 150) = 18, so 4 x 25 = 100 <= 120; summary 4 x 9 = 36 <= 60). Abuse stays bounded by the shared public budget: every public address together never exceeds
 * `public`, which is the single global budget these routes had before the per-address split; one address can take at
 * most half of it. No server-to-server secret exists for storefront-to-backend calls, so none is invented here.
 */
export const CATALOG_CARDS_BUDGET: CatalogReadBudget = { perAddress: 120, public: 240, server: 1200 }
export const CATALOG_SUMMARY_BUDGET: CatalogReadBudget = { perAddress: 60, public: 120, server: 600 }

type HeaderSource = Parameters<typeof clientIpOf>[0]

export async function admitCatalogRead(
  req: HeaderSource,
  name: string,
  budget: CatalogReadBudget,
  store: Pick<RateLimitStore, "take">,
  now?: number
): Promise<boolean> {
  const take = async (key: string, max: number) => {
    try {
      return (await store.take(key, 60_000, max, 1, now)).allowed
    } catch {
      return true // a read limit fails open, as every other public read limit does
    }
  }
  const ip = clientIpOf(req)
  if (!ip) return take(`${name}:server`, budget.server)
  if (!(await take(`${name}:ip:${ipDigest(ip)}`, budget.perAddress))) return false
  return take(`${name}:public`, budget.public)
}
