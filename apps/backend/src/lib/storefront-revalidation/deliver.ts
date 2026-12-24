import type { CatalogEvent } from "./batch"
import { resolveChange, type GraphQuery } from "./resolve"

export async function deliverCatalogChange(query: GraphQuery, events: CatalogEvent[], target: string, secret: string) {
  const change = await resolveChange(query, events)
  const url = new URL(target)
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/api/revalidate") throw new Error("Invalid revalidation URL")
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-revalidate-secret": secret },
    body: JSON.stringify(change),
    signal: AbortSignal.timeout(5000),
    redirect: "error",
  })
  if (!response.ok) throw new Error("Catalog revalidation refused")
  const result = await response.json()
  if (result.revalidated !== true) throw new Error("Catalog revalidation not acknowledged")
}
