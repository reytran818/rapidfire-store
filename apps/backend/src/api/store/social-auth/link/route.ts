import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { linkPendingIdentity } from "../../../../lib/social-auth/identities"
import type { SocialLinkBody } from "../validators"

// POST /store/social-auth/link { auth_identity_id, code }
// The signed-in customer (they just used the account's password) claims the pending Google / Apple
// identity. Requires the one-time code issued by /complete, the identity's verified email to equal the
// customer's email, and no other identity of that provider on the customer.
export async function POST(req: AuthenticatedMedusaRequest<SocialLinkBody>, res: MedusaResponse) {
  const customerId = req.auth_context?.actor_id
  if (!customerId) {
    throw new MedusaError(MedusaError.Types.UNAUTHORIZED, "Customer authentication required")
  }
  const result = await linkPendingIdentity(req.scope, {
    customerId,
    authIdentityId: req.validatedBody.auth_identity_id,
    code: req.validatedBody.code,
  })
  if (!result.ok) {
    const message =
      result.reason === "email_mismatch"
        ? "This sign-in uses a different email address than your account, so it cannot be linked."
        : result.reason === "provider_already_linked"
          ? "A sign-in of this type is already linked to your account."
          : "This link has expired. Start the sign-in again."
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, message)
  }
  res.json({ linked: true, provider: result.provider })
}
