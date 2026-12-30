import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { buildView } from "../../../lib/shop-settings/admin"

// GET /admin/shop-settings (owner only, see lib/staff/route-policy.ts): every setting with the value that applies,
// where it comes from (stored / server / default), its version, and the server-only items as "set: yes / no".
// Secrets and their values never appear here.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  res.json(await buildView(req.scope))
}
