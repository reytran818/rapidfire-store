import { Modules } from "@medusajs/framework/utils"

type Resolve = (key: string) => any

/**
 * Unit mocks only. Production authorizes every request from StaffModuleService.staffAccessSnapshot, one SQL
 * statement (see modules/staff/__tests__/pending-account.integration.spec.ts for it against Postgres). Mocks that
 * already stub the user module's listUsers and the staff module's pendingStaffAccount / listStaffRoleAssignments get
 * the snapshot answered from those same stubs. Tests about the atomicity of the snapshot itself must NOT use this:
 * they model it as one synchronous read (invite-role-acceptance.unit.spec.ts).
 */
export function composedAccessSnapshot(resolve: Resolve) {
  return async (userId: string) => {
    const users = await resolve(Modules.USER).listUsers({ id: userId }, { select: ["id", "metadata"], take: 1 })
    if (!users?.length) return { live: false, deactivated: false, invite: null, role: null }
    const staff = resolve("staff")
    const invite = (await staff.pendingStaffAccount?.(userId)) ?? null
    const role = (await staff.listStaffRoleAssignments({ user_id: userId }, { take: 1 }))[0]?.role ?? null
    return { live: true, deactivated: users[0].metadata?.status === "DEACTIVATED", invite, role }
  }
}
