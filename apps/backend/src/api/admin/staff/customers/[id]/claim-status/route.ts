import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { loadClaimStatus } from "../../../../../../lib/email/claim-status"
import { isValidId } from "../../../../../../lib/recommendations/http"

// GET /admin/staff/customers/:id/claim-status
// Read-only. Is this imported customer unclaimed, claimed or not an import; when was the last claim email sent;
// is the hourly email limit (3 per recipient) holding the next one back, and until when. Shows a masked address
// only: no name, full email, token or address. Needs `customers.view`.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const customerId = req.params.id
  const loaded = isValidId(customerId) ? await loadClaimStatus(req.scope as never, customerId) : null
  if (!loaded) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Customer not found")
  }
  res.setHeader("Cache-Control", "private, no-store")
  res.json({ claim_status: loaded.status })
}
