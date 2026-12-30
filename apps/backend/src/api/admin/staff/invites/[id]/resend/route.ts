import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { annotateAudit } from "../../../../../../lib/staff/gate"
import { actorOf } from "../../../../../../lib/staff/http"
import { emailStaffInvite } from "../../../../../../lib/staff/invite-email"
import { resendStaffInvite } from "../../../../../../lib/staff/invites"

// POST /admin/staff/invites/:id/resend -> a fresh accept token, emailed again (the old one stops working). A manager only for invites
// for roles below manager.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { invite, token } = await resendStaffInvite(req.scope, { id: actorOf(req), type: req.auth_context?.actor_type === "api-key" ? "api-key" : "user" }, req.params.id)
  annotateAudit(res, { action: "staff.invite_resent", targetType: "invite", targetId: invite.id, summary: `staff invite resent for role ${invite.role ?? "none"}`, changes: { role: invite.role } })
  res.json({ invite, token, emailed: await emailStaffInvite(req.scope, invite, token) })
}
