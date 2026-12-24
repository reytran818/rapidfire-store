import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { loadAll, pageFromQuery } from "../../../../lib/admin/paging"
import { MANAGER_ASSIGNABLE_ROLES, OWNER_ONLY_ROLE_REASONS, PERMISSIONS, ROLES, ROLE_DESCRIPTIONS, ROLE_LABELS, ROLE_PERMISSIONS, unassignedAccessFrom } from "../../../../lib/staff/roles"
import { staffService } from "../../../../lib/staff/service"

type UserRow = { id: string; email: string; first_name: string | null; last_name: string | null }

// GET /admin/staff/roles?limit=&offset= (staff.invite: owner, manager) -> the role matrix, one page of admin users with their role (null = no role
// yet, which keeps full access under STAFF_UNASSIGNED_ACCESS=full), and a summary over every user. The summary
// counts all accounts, not only the page, so the badges on the screen stay true.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { limit, offset } = pageFromQuery(req.query as Record<string, unknown>, { defaultLimit: 50, maxLimit: 200 })
  const usersModule = req.scope.resolve(Modules.USER) as {
    listUsers: (f: Record<string, unknown>, c?: Record<string, unknown>) => Promise<UserRow[]>
  }
  const service = staffService(req.scope)
  const users = await loadAll((skip, take) =>
    usersModule.listUsers({}, { select: ["id", "email", "first_name", "last_name"], skip, take, order: { email: "ASC", id: "ASC" } })
  )
  const assignments = await loadAll((skip, take) => service.listStaffRoleAssignments({}, { skip, take, order: { id: "ASC" } }))
  const byUser = new Map(assignments.map((a) => [a.user_id, a]))
  const summary = {
    legacy_full: users.filter((u) => byUser.get(u.id)?.role === "legacy_full").length,
    unassigned: users.filter((u) => !byUser.get(u.id)?.role).length,
  }
  res.json({
    unassigned_access: unassignedAccessFrom(),
    roles: ROLES.map((key) => ({
      key,
      label: ROLE_LABELS[key],
      description: ROLE_DESCRIPTIONS[key],
      permissions: ROLE_PERMISSIONS[key],
    })),
    permissions: PERMISSIONS,
    summary,
    manager_assignable_roles: MANAGER_ASSIGNABLE_ROLES,
    // Roles below manager that only an owner may give (owner question 73: accountant), with the reason a manager sees.
    owner_only_roles: OWNER_ONLY_ROLE_REASONS,
    count: users.length,
    limit,
    offset,
    users: users.slice(offset, offset + limit).map((u) => ({
      id: u.id,
      email: u.email,
      name: [u.first_name, u.last_name].filter(Boolean).join(" ") || null,
      role: byUser.get(u.id)?.role ?? null,
      assigned_by: byUser.get(u.id)?.assigned_by ?? null,
      assigned_at: byUser.get(u.id)?.updated_at ?? null,
    })),
  })
}
