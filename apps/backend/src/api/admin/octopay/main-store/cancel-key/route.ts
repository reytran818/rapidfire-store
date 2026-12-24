import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { delegateToVendor } from "../../../../../lib/octopay/vendor-route"

// Plugin 0.9.2 serves this path with AUTHENTICATE = false and authenticates in its own middleware, after our staff
// gate. This application route of the same path overrides it: Medusa's normal admin authentication runs first, the
// staff gate sees the actor and enforces owner-only (settings.edit), then the vendor handler runs unchanged.
// No AUTHENTICATE export on purpose (Medusa defaults it to true).

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  return delegateToVendor(req, res, "admin/octopay/main-store/cancel-key", "GET")
}

export async function POST(req: MedusaRequest, res: MedusaResponse) {
  return delegateToVendor(req, res, "admin/octopay/main-store/cancel-key", "POST")
}

export async function DELETE(req: MedusaRequest, res: MedusaResponse) {
  return delegateToVendor(req, res, "admin/octopay/main-store/cancel-key", "DELETE")
}
