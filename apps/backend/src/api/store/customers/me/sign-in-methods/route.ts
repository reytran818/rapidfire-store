import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { listSignInMethods } from "../../../../../lib/social-auth/identities"

// GET /store/customers/me/sign-in-methods
// { has_password, providers: [{ provider, email, private_relay, can_unlink }] } for the signed-in customer.
// The built-in /store/customers/me* middleware already requires a customer session or bearer token.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const customerId = req.auth_context?.actor_id
  if (!customerId) {
    throw new MedusaError(MedusaError.Types.UNAUTHORIZED, "Customer authentication required")
  }
  res.json(await listSignInMethods(req.scope, customerId))
}
