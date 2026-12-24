import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { safeHttpsUrl } from "../../../../../lib/tracking/carriers"

type Entry = { number?: unknown; url?: unknown; carrier?: unknown }

/** Pure: the tracking entries a customer may see, from the fulfillments' metadata. Allow-listed, https only. */
export function publicTracking(
  fulfillments: Array<{ canceled_at?: unknown; metadata?: { tracking?: Entry[] } | null }> | null | undefined
): Array<{ number: string | null; url: string; carrier: string | null }> {
  const seen = new Set<string>()
  const out: Array<{ number: string | null; url: string; carrier: string | null }> = []
  for (const f of fulfillments ?? []) {
    if (f.canceled_at) continue
    const list = Array.isArray(f.metadata?.tracking) ? f.metadata!.tracking! : []
    for (const e of list.slice(0, 10)) {
      const url = safeHttpsUrl(typeof e?.url === "string" ? e.url : null)
      if (!url || seen.has(url)) continue
      seen.add(url)
      out.push({
        number: typeof e.number === "string" ? e.number.slice(0, 60) : null,
        url,
        carrier: typeof e.carrier === "string" ? e.carrier.slice(0, 20) : null,
      })
    }
  }
  return out
}

// GET /store/orders/:id/tracking -> { tracking: [{ number, url, carrier }] }
// Store order responses expose only public fulfillment scalars, without metadata or labels. Order pages read
// the validated tracking links from here instead. Like the core order route it is open by order id (unguessable); it returns only
// the allow-listed fields above, https links only.
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as {
    graph: (a: { entity: string; fields: string[]; filters: Record<string, unknown> }) => Promise<{
      data: Array<{ fulfillments?: Array<{ canceled_at?: unknown; metadata?: { tracking?: Entry[] } | null }> }>
    }>
  }
  const { data } = await query.graph({
    entity: "order",
    fields: ["id", "fulfillments.canceled_at", "fulfillments.metadata"],
    filters: { id: req.params.id, is_draft_order: false },
  })
  res.json({ tracking: publicTracking(data[0]?.fulfillments) })
}
