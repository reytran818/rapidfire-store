import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { HttpTypes } from "@medusajs/framework/types"
import { MedusaError } from "@medusajs/framework/utils"
import { acceptStaffInvite } from "../../../../lib/staff/account-creation"
import { InviteAcceptRefusal } from "../../../../lib/staff/invites"

// Core middleware authenticates the unregistered identity and validates the token and body.
export const AUTHENTICATE = false

export async function POST(req: AuthenticatedMedusaRequest<HttpTypes.AdminAcceptInvite, HttpTypes.AdminGetInviteAcceptParams>, res: MedusaResponse) {
  if (req.auth_context.actor_id) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "The user is already authenticated and cannot accept an invite.")
  }
  try {
    const users = await acceptStaffInvite(req.scope, {
      invite_token: req.filterableFields.token as string,
      auth_identity_id: req.auth_context.auth_identity_id,
      user: { ...req.validatedBody, email: req.validatedBody.email ?? undefined },
    })
    res.status(200).json({ user: users[0] })
  } catch (error) {
    // A refused staff role (inviter lost the authority, unreadable invite, failed assignment): nothing was created and
    // the invite stands, so say why. Every other failure keeps the core's opaque answer.
    if (error instanceof InviteAcceptRefusal) {
      res.status(403).json({ type: "not_allowed", code: error.code, message: error.message })
      return
    }
    res.status(401).json({ message: "Unauthorized" })
  }
}
