import { MedusaError } from "@medusajs/framework/utils"
import { recordAudit } from "../audit"
import { assertStaffRoleTarget, otherLiveOwners } from "../owners"
import { LEGACY_ROLE, roleChangeRefusal } from "../roles"
import { staffService, type Scope } from "../service"

// Unit fixtures replace module storage only. PostgreSQL triggers and transaction fencing are separately
// exercised with independent connections in modules/staff/__tests__/owner-database.spec.ts.
export async function setFixtureStaffRole(scope: Scope, userId: string, role: string | null, actorId: string | null) {
  const service = staffService(scope)
  await assertStaffRoleTarget(scope, userId, role)
  const [existing] = await service.listStaffRoleAssignments({ user_id: userId }, { take: 1 })
  const before = existing?.role ?? null
  if (before === role) return { before, changed: false, entryId: null }
  if (before === "owner" && role !== "owner" && (await otherLiveOwners(scope, userId)) === 0) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Keep at least one owner: assign another owner first.")
  }
  if (existing && role === null) await service.deleteStaffRoleAssignments(existing.id)
  else if (existing && role) await service.updateStaffRoleAssignments({ id: existing.id, role, assigned_by: actorId ?? "script" })
  else if (role) await service.createStaffRoleAssignments({ user_id: userId, role, assigned_by: actorId ?? "script" })
  const entryId = await recordAudit(scope, { actorId, action: "staff.role_changed", targetType: "user", targetId: userId, changes: { before: { role: before }, after: { role } } })
  return { before, changed: true, entryId }
}

/**
 * Mirror of StaffModuleService.assignStaffRole: the caller's authority on fresh fixture roles, then the change. Route
 * fixtures assume the gate already admitted the caller, so an actor with no fixture row stands for full access; the
 * authority rule itself is exercised against the real service in modules/staff/__tests__/assign-staff-role.unit.spec.ts.
 */
export async function assignFixtureStaffRole(scope: Scope, userId: string, role: string | null, actor: { id: string; type: "user" | "api-key" }) {
  const service = staffService(scope)
  const actorRole = actor.type === "api-key"
    ? ((await service.listStaffApiKeyRoles({ api_key_id: actor.id }, { take: 1 }))[0]?.role ?? LEGACY_ROLE)
    : ((await service.listStaffRoleAssignments({ user_id: actor.id }, { take: 1 }))[0]?.role ?? LEGACY_ROLE)
  const [existing] = await service.listStaffRoleAssignments({ user_id: userId }, { take: 1 })
  const refusal = roleChangeRefusal({ actorId: actor.id, actorRole, targetUserId: userId, from: existing?.role ?? null, to: role })
  if (refusal) throw new MedusaError(MedusaError.Types.FORBIDDEN, refusal)
  return setFixtureStaffRole(scope, userId, role, actor.id)
}
