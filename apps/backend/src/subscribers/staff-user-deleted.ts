import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { IUserModuleService } from "@medusajs/framework/types"
import { withStaffAccountLock } from "../lib/staff/owners"
import { forgetRole } from "../lib/staff/role-lookup"
import { staffService } from "../lib/staff/service"

// A deleted admin user must not leave a role row behind: an orphan owner row would otherwise keep the "keep at least one
// owner" check satisfied (the check also counts only owners whose user still exists).
export default async function staffUserDeleted({ event: { data }, container }: SubscriberArgs<{ id: string }>) {
  try {
    await withStaffAccountLock(container, async () => {
      const [user] = await container.resolve<IUserModuleService>(Modules.USER).listUsers({ id: data.id }, { select: ["id"], take: 1 })
      // A delayed event may refer to a deletion that was compensated. Never remove a restored user's role.
      if (user) {
        return
      }
      const service = staffService(container)
      const rows = await service.listStaffRoleAssignments({ user_id: data.id }, { take: 5 })
      if (rows.length) {
        await service.deleteStaffRoleAssignments(rows.map((r) => r.id))
      }
      forgetRole(data.id)
    })
  } catch (error) {
    ;(container.resolve(ContainerRegistrationKeys.LOGGER) as { warn(m: string): void }).warn(
      `[staff] could not remove the role of deleted user ${data.id}: ${(error as Error).message?.slice(0, 200)}`
    )
  }
}

export const config: SubscriberConfig = {
  event: "user.deleted",
  context: { subscriberId: "staff-user-deleted" },
}
