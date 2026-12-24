import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { mixedView } from "../../../../lib/shipping-accounts/service"

// Customers whose orders went out on more than one account (to clean up with an explicit reassignment).
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  res.json(await mixedView(req.scope))
}
