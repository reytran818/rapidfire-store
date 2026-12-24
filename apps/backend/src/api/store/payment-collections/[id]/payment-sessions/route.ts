import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { POST as initiatePayment } from "@medusajs/medusa/api/store/payment-collections/[id]/payment-sessions/route"
import { withDeliveryPayment } from "../../../../../lib/delivery/routes"

// Preserve Medusa's validation and response while serializing the whole attempt.
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  return withDeliveryPayment(req, "collection", () =>
    initiatePayment(req as any, res),
  )
}
