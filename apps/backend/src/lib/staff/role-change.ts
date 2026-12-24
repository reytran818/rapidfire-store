import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { withStaffSystemEffect } from "../../modules/staff/authorization"
import type { CommittedRoleChange } from "../../modules/staff/service"
import { alertRoleChange } from "./alerts"
import { forgetRole } from "./role-lookup"
import { isEscalation } from "./roles"
import { staffService, type Scope } from "./service"

/** The database already committed the audit and alert outbox. Delivery failure leaves a retryable request. */
export async function reportCommittedRoleChange(scope: Scope, userId: string, role: string | null, actorId: string | null, change: CommittedRoleChange): Promise<void> {
  if (!change.changed) return
  forgetRole(userId)
  if (!isEscalation(change.before, role)) return
  try {
    const entryId = change.entryId
    if (!entryId) throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "A durable role grant needs its committed alert id")
    await withStaffSystemEffect(() => staffService(scope).deliverRoleAlert(entryId, (reconcile = false) =>
      alertRoleChange(scope, { actorId, targetUserId: userId, from: change.before, to: role, entryId }, reconcile)
    ))
  } catch {
    try {
      scope.resolve<{ warn(message: string): void }>(ContainerRegistrationKeys.LOGGER).warn("[staff] committed role grant alert remains pending")
    } catch { /* The outbox survives a missing logger too. */ }
  }
}

/** Scheduled recovery covers process death, failed delivery and changes outside HTTP or the assignment script. */
export async function retryStaffRoleAlerts(scope: Scope): Promise<void> {
  const service = staffService(scope)
  const pending = await service.pendingRoleAlerts()
  const reconcile = typeof service.reconcilingRoleAlerts === "function" ? await service.reconcilingRoleAlerts() : []
  for (const alert of [...pending, ...reconcile]) {
    await reportCommittedRoleChange(scope, alert.target_user_id, alert.to_role, alert.actor_id, { before: alert.from_role, changed: true, entryId: alert.id })
  }
}
