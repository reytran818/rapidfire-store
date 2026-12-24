import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { octocartDeliveryPayment } from "../../../../lib/delivery/octocart"

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  return octocartDeliveryPayment(req, res, "payment-session")
}
