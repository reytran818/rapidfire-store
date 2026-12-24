import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { completeSocialSignIn } from "../../../../lib/social-auth/identities"
import type { SocialCompleteBody } from "../validators"

// POST /store/social-auth/complete
// Called by the storefront's server right after a Google / Apple callback, with the (actorless or
// customer) token the callback returned as the bearer. It never trusts a client-supplied email: the
// identity, its provider and its verified email are read from the auth identity the token names.
//   signed_in      -> the identity now belongs to a customer; `needs_refresh` says the token has no
//                     actor yet (POST /auth/token/refresh with it returns the customer token)
//   link_required  -> a customer with this email exists and has not been proven yours: sign in with
//                     its password, then POST /store/social-auth/link with the code returned here
//   conflict / rejected -> nothing was created or linked
// With { intent: "connect" } (a signed-in shopper adding a provider) it never signs in, creates or links:
// it only returns link_required with the one-time code for /link.
export async function POST(req: AuthenticatedMedusaRequest<SocialCompleteBody>, res: MedusaResponse) {
  const authIdentityId = req.auth_context?.auth_identity_id
  if (!authIdentityId) {
    throw new MedusaError(MedusaError.Types.UNAUTHORIZED, "Authentication required")
  }
  const result = await completeSocialSignIn(req.scope, authIdentityId, {
    connect: req.validatedBody?.intent === "connect",
  })
  if (result.status === "signed_in") {
    res.json({
      status: "signed_in",
      created: result.created,
      linked: result.linked,
      needs_refresh: !req.auth_context.actor_id,
    })
    return
  }
  if (result.status === "link_required") {
    res.json({
      status: "link_required",
      provider: result.provider,
      email: result.email,
      auth_identity_id: result.authIdentityId,
      code: result.linkCode,
    })
    return
  }
  res.json({ status: result.status })
}
