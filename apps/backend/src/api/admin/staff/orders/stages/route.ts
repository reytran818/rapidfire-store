import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { GET as getOrderStages } from "../../order-stages/route"

// Both staff stage URLs use the same actionable-order query and late-order response.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  return getOrderStages(req, res)
}
