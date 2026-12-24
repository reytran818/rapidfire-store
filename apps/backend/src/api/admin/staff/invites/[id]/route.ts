import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { annotateAudit } from "../../../../../lib/staff/gate"
import { actorOf } from "../../../../../lib/staff/http"
import { revokeStaffInvite } from "../../../../../lib/staff/invites"

// DELETE /admin/staff/invites/:id -> revokes a pending invite. A manager only for invites for roles below manager.
export async function DELETE(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const invite = await revokeStaffInvite(req.scope, { id: actorOf(req), type: req.auth_context?.actor_type === "api-key" ? "api-key" : "user" }, req.params.id)
  annotateAudit(res, { action: "staff.invite_revoked", targetType: "invite", targetId: invite.id, summary: `staff invite revoked for role ${invite.role ?? "none"}`, changes: { role: invite.role } })
  res.json({ id: invite.id, deleted: true })
}
