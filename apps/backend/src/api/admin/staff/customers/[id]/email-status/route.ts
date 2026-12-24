import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { loadCustomerEmailStatus } from "../../../../../../lib/email/customer-status"
import { isValidId } from "../../../../../../lib/recommendations/http"

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const status = isValidId(req.params.id) ? await loadCustomerEmailStatus(req.scope, req.params.id) : null
  if (!status) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Customer not found")
  res.setHeader("Cache-Control", "private, no-store")
  res.json({ email_status: status })
}
