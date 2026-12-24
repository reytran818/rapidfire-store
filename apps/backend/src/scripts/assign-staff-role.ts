import type { ExecArgs } from "@medusajs/framework/types"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import { withStaffAccountLock } from "../lib/staff/owners"
import { reportCommittedRoleChange } from "../lib/staff/role-change"
import { ROLES, ROLE_LABELS, isStaffRole } from "../lib/staff/roles"
import { staffService } from "../lib/staff/service"

// Assign (or remove) a staff role from the command line. Needed once, to name the first owner; after that the
// admin page "Staff" does it.
//
//   npx medusa exec ./src/scripts/assign-staff-role.ts                         list admin users and their roles
//   npx medusa exec ./src/scripts/assign-staff-role.ts -- --email=staff@example.com --role=owner
//   npx medusa exec ./src/scripts/assign-staff-role.ts -- --email=staff@example.com --role=none     remove the role
//
//   npx medusa exec ./src/scripts/assign-staff-role.ts -- --api-key=<id> --role=integration --actor=<owner-user-id>
//
// Roles: owner, manager, fulfilment, support, accountant, integration, desk, catalog, marketing, content. A user with no role is read-only unless
// STAFF_UNASSIGNED_ACCESS=full is set. The list prints ids and roles only, never addresses.
export default async function assignStaffRole({ container, args }: ExecArgs) {
  const argv = [...(args ?? []), ...process.argv.slice(2)]
  const flag = (name: string) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
  const apiKeyId = flag("api-key")?.trim()
  const actorId = flag("actor")?.trim()
  const email = flag("email")?.trim().toLowerCase()
  const roleArg = flag("role")?.trim().toLowerCase()
  const service = staffService(container)
  if (apiKeyId) {
    if (email || !roleArg || !actorId) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Pass --api-key=<id> --role=<role|none> --actor=<owner-user-id>, without --email")
    }
    const role = roleArg === "none" ? null : roleArg
    const change = await service.setApiKeyStaffRole(apiKeyId, role, actorId)
    console.log(change.changed ? `API key ${apiKeyId}: ${change.before ?? "none"} -> ${role ?? "none"}` : "No change: that key already has that role")
    return
  }
  const users = (await (container.resolve(Modules.USER) as {
    listUsers: (f: Record<string, unknown>, c?: Record<string, unknown>) => Promise<Array<{ id: string; email: string }>>
  }).listUsers({}, { select: ["id", "email"], take: 500 }))
  if (!email && !roleArg) {
    const assignments = await service.listStaffRoleAssignments({}, { take: 1000 })
    const roleOf = new Map(assignments.map((a) => [a.user_id, a.role]))
    console.log(`${users.length} admin users:`)
    for (const u of users) {
      const role = roleOf.get(u.id)
      console.log(`  ${u.id}  ${role ? (isStaffRole(role) ? ROLE_LABELS[role] : role) : "(no role: read-only by default)"}`)
    }
    console.log(`\nAssign: npx medusa exec ./src/scripts/assign-staff-role.ts -- --email=<address> --role=${ROLES.join("|")}|none`)
    return
  }
  if (!email || !roleArg) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Pass both --email=<address> and --role=<role|none>")
  }
  const role = roleArg === "none" ? null : roleArg
  if (role && !isStaffRole(role)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, `Unknown role "${role}". Use one of: ${ROLES.join(", ")}, none`)
  }
  const user = users.find((u) => u.email.toLowerCase() === email)
  if (!user) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "No admin user with that email address")
  }
  const change = await withStaffAccountLock(container, async () => {
    const committed = await service.setStaffRole(user.id, role, null)
    await reportCommittedRoleChange(container, user.id, role, null, committed)
    return committed
  })
  if (!change.changed) {
    console.log("No change: that user already has that role")
    return
  }
  const before = change.before
  console.log(`Role for ${user.id}: ${before ?? "none"} -> ${role ?? "none"}`)
}
