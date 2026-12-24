import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { isTrackingEnabled, visitorHashSecret } from "../../../../lib/visitor-tracking/config"
import { buildDashboard, parseDays } from "../../../../lib/visitor-tracking/dashboard"
import { dbOf } from "../../../../lib/visitor-tracking/service-access"

// GET /admin/visitors/stats?days=30 (1..365). Admin session or API key (Medusa authenticates /admin/*).
// Visitors, sessions, new vs returning, top pages, top products, sources and campaigns, devices,
// countries and cities, funnel with conversion rates, all over Los Angeles calendar days.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  const dashboard = await buildDashboard(dbOf(req.scope), { days: parseDays(req.query.days), now: new Date() })

  const ids = dashboard.top_products.map((p) => p.product_id)
  const titles = new Map<string, { title: string; handle: string | null }>()
  if (ids.length > 0) {
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({ entity: "product", fields: ["id", "title", "handle"], filters: { id: ids } })
    for (const p of data as { id: string; title: string; handle?: string }[]) {
      titles.set(p.id, { title: p.title, handle: p.handle ?? null })
    }
  }

  res.json({
    tracking: { enabled: isTrackingEnabled(), hash_secret_configured: !!visitorHashSecret() },
    ...dashboard,
    top_products: dashboard.top_products.map((p) => ({
      ...p,
      title: titles.get(p.product_id)?.title ?? null,
      handle: titles.get(p.product_id)?.handle ?? null,
    })),
  })
}
