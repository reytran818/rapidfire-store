import { authenticate } from "@medusajs/framework/http"
import type { AuthenticatedMedusaRequest, MedusaNextFunction, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { isSocialProvider } from "../../../lib/social-auth/config"
import { isSocialAuthIdentity } from "../../../lib/social-auth/identities"

// Core POST /store/customers accepts an actorless token and creates a customer with the email from the
// BODY. The core workflow never compares that email with the identity, so without this guard:
//  - a Google/Apple shopper could create a customer under someone else's email tied to their own identity, and
//  - anyone could register an emailpass identity for their own address, then POST /store/customers with a
//    victim's email, and lock the real owner out (unique email per has_account, no reset mail to either side).
// Social customers are created only through POST /store/social-auth/complete. For an emailpass identity the body
// email must equal the identity's own login (entity_id), exactly, after the whitespace trim the storefront applies.
export const authenticateForCustomerCreate = authenticate("customer", ["session", "bearer"], {
  allowUnregistered: true,
})

type IdentityRow = { provider_identities?: Array<{ provider: string; entity_id: string }> }

function bodyEmail(req: AuthenticatedMedusaRequest): { raw: unknown; target: Record<string, unknown> | null } {
  const validated = (req as { validatedBody?: unknown }).validatedBody
  const source = validated && typeof validated === "object" ? validated : req.body
  return source && typeof source === "object" ? { raw: (source as Record<string, unknown>).email, target: source as Record<string, unknown> } : { raw: undefined, target: null }
}

export async function blockSocialIdentityCustomerCreate(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const ctx = req.auth_context
  if (await isSocialAuthIdentity(req.scope, ctx?.auth_identity_id, ctx?.auth_provider)) {
    res.status(403).json({
      type: "not_allowed",
      message: "Accounts for Google and Apple sign-in are created by the sign-in itself.",
    })
    return
  }
  if (!ctx?.auth_identity_id) {
    next()
    return
  }
  let row: IdentityRow
  try {
    const auth = req.scope.resolve(Modules.AUTH) as {
      retrieveAuthIdentity: (id: string, config?: Record<string, unknown>) => Promise<IdentityRow>
    }
    row = await auth.retrieveAuthIdentity(ctx.auth_identity_id, { relations: ["provider_identities"] })
  } catch {
    // Unknown identity: let the core route fail it.
    next()
    return
  }
  const emailpass = (row.provider_identities ?? []).filter((p) => p.provider === "emailpass" && !isSocialProvider(p.provider))
  if (!emailpass.length) {
    next()
    return
  }
  const { raw, target } = bodyEmail(req)
  if (raw === undefined || raw === null) {
    next()
    return
  }
  const typed = typeof raw === "string" ? raw.trim() : null
  if (typed === null || !emailpass.some((p) => p.entity_id === typed)) {
    res.status(400).json({
      type: "invalid_data",
      message: "The email must be the one you signed up with.",
    })
    return
  }
  // Hand the core route exactly the identity's login, never a padded copy of it.
  if (target) target.email = typed
  if (req.body && typeof req.body === "object") (req.body as Record<string, unknown>).email = typed
  next()
}
