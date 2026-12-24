import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { isSocialProvider } from "../../../../../../lib/social-auth/config"
import { unlinkProvider } from "../../../../../../lib/social-auth/identities"

// DELETE /store/customers/me/sign-in-methods/:provider (google | apple)
// Unlinks a provider, but only while another way to sign in remains (a password the customer can use,
// or another linked provider).
export async function DELETE(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const customerId = req.auth_context?.actor_id
  if (!customerId) {
    throw new MedusaError(MedusaError.Types.UNAUTHORIZED, "Customer authentication required")
  }
  const provider = req.params.provider
  if (!isSocialProvider(provider)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Unknown sign-in method")
  }
  await unlinkProvider(req.scope, customerId, provider)
  res.json({ unlinked: true, provider })
}
