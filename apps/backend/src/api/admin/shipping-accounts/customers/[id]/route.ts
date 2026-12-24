import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { customerView } from "../../../../../lib/shipping-accounts/service"

// Every shipping account ever used for this customer account, with first and last order and the mixed flag.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  res.json(await customerView(req.scope, req.params.id))
}
