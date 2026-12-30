import { revalidatePath, revalidateTag } from "next/cache"
import { noteCatalogChange } from "@lib/data/catalog-change-clock"
import { clearCatalogIndexMemo } from "@lib/data/catalog-memo"
import { catalogPlan, isShopSettingsOnly } from "@lib/revalidation/catalog"
import { createCloudflarePurge } from "@lib/revalidation/cloudflare"
import { purgeCatalogEdge } from "@lib/revalidation/edge"
import { createRateLimit, readChange, validSecret } from "@lib/revalidation/request"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const allowFailedAuth = createRateLimit(300, 60_000)
const allowRevalidation = createRateLimit(60, 60_000)
const headers = { "Cache-Control": "private, no-store", "CDN-Cache-Control": "no-store" }
const reply = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers })

export async function POST(request: Request) {
  if (!process.env.REVALIDATE_SECRET || process.env.REVALIDATE_SECRET.length < 32) return reply(503, { error: "Revalidation unavailable" })
  if (!validSecret(request.headers.get("x-revalidate-secret") ?? "", process.env.REVALIDATE_SECRET)) {
    return allowFailedAuth() ? reply(401, { error: "Unauthorized" }) : reply(429, { error: "Rate limited" })
  }
  if (!allowRevalidation()) return reply(429, { error: "Rate limited" })
  let change
  try {
    change = await readChange(request)
  } catch {
    return reply(400, { error: "Invalid catalog change" })
  }
  try {
    const plan = catalogPlan(change)
    // A change of shop settings alone (contact details, the New window ...) leaves the catalog and its listings as they are.
    if (!isShopSettingsOnly(change)) {
      // The listing API keeps a short per-process index; drop it before any rebuild or purge can read it.
      clearCatalogIndexMemo()
      // A listing remembered before this change never stands in for a failed read again (listing-recovery.ts).
      noteCatalogChange()
    }
    for (const tag of plan.tags) revalidateTag(tag)
    // `/api/product-detail/[handle]` is in the plan for the edge purge only. It reads through the tags above, and Next can
    // expire no pattern of a route handler: it does nothing but log a warning, on every order.
    for (const path of plan.paths) if (!/^\/api\/.*\[/.test(path)) revalidatePath(path, path.startsWith("/api/") || path === "/sitemap.xml" ? undefined : "page")
    // Origin caches are expired first; then the edge copies are purged (off, and logged once, without Cloudflare variables).
    const edgePurged = await purgeCatalogEdge(plan, createCloudflarePurge(process.env, { targets: (country) => import("@lib/revalidation/edge-targets").then((m) => m.catalogTargets(country)) }))
    return reply(200, { revalidated: true, edgePurged, tags: plan.tags.length, paths: plan.paths.length })
  } catch {
    return reply(503, { error: "Revalidation unavailable" })
  }
}
