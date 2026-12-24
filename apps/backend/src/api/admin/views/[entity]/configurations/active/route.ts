import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { assertOwnViewConfiguration, coreViewHandler } from "../../../../../../lib/staff/view-ownership"

// GET reads only the caller's own active view (core, unchanged). POST checks the chosen view with the same uniform
// not-found as the :id route, so a foreign view id cannot be told apart from a missing one; null clears as before.

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  return coreViewHandler("active", "GET")(req, res)
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const id = ((req.validatedBody ?? req.body) as { view_configuration_id?: unknown } | undefined)?.view_configuration_id
  if (id !== null) await assertOwnViewConfiguration(req, id)
  return coreViewHandler("active", "POST")(req, res)
}
