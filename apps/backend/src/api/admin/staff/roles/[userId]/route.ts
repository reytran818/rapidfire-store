import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { annotateAudit } from "../../../../../lib/staff/gate"
import { actorOf, parseOrThrow } from "../../../../../lib/staff/http"
import { withStaffAccountLock } from "../../../../../lib/staff/owners"
import { reportCommittedRoleChange } from "../../../../../lib/staff/role-change"
import { ROLES } from "../../../../../lib/staff/roles"
import { staffService } from "../../../../../lib/staff/service"

const Body = z.object({ role: z.enum(ROLES).nullable() }).strict()

// POST /admin/staff/roles/:userId { role: <staff role> | null }
// Needs `staff.invite` at the gate (owner, manager). The staff module service then decides, inside the role transaction,
// on freshly read roles: an owner (staff.manage) may give or remove any role; a manager only gives roles below manager,
// never to their own account or to an owner, manager or full-access account, and never removes a role (owner decision
// 2026-12-04). The last owner cannot be demoted. The database writes the activity-log row with before/after in the same
// transaction; owner and manager grants email staff.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const actor = actorOf(req)
  const { role } = parseOrThrow(Body, req.body)
  const userId = req.params.userId
  const service = staffService(req.scope)
  const changed = await withStaffAccountLock(req.scope, async () => {
    const change = await service.assignStaffRole(userId, role, { id: actor, type: req.auth_context?.actor_type === "api-key" ? "api-key" : "user" })
    if (!change.changed) return false
    // Mark immediately after commit, before either delivery or Redis release can fail. The gate must not
    // replace this transaction's audit with a generic failure row or duplicate the committed grant alert.
    annotateAudit(res, { committedEntryId: change.entryId ?? undefined })
    await reportCommittedRoleChange(req.scope, userId, role, actor, change)
    return true
  })
  res.json({ user_id: userId, role, changed })
}
