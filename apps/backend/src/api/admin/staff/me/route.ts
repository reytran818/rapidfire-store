import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { roleOf } from "../../../../lib/staff/role-lookup"
import { LEGACY_LABEL, LEGACY_ROLE, ROLE_LABELS, isStaffRole, permissionsForActor, unassignedAccessFrom } from "../../../../lib/staff/roles"
import { userIdOf } from "../../../../lib/staff/http"
import { staffService } from "../../../../lib/staff/service"

// GET /admin/staff/me -> the signed-in user's role and permission keys, so the admin can hide buttons the server
// would refuse anyway. The server (lib/staff/gate.ts) is what enforces; this is a convenience. Every signed-in role may
// read it (owner decision 2026-12-04, staff self-read): it answers only for the caller (auth context), never a parameter.
// A secret API key answers with its own assigned role (unassigned keys keep full access, as at the gate).
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const userId = userIdOf(req)
  const keyId = req.auth_context?.actor_type === "api-key" ? req.auth_context.actor_id : null
  const role = userId ? await roleOf(req.scope, userId)
    : keyId ? (await staffService(req.scope).listStaffApiKeyRoles({ api_key_id: keyId }, { take: 1 }))[0]?.role ?? LEGACY_ROLE
      : null
  const unassigned = unassignedAccessFrom()
  res.json({
    user_id: userId,
    role,
    role_label: role === LEGACY_ROLE ? LEGACY_LABEL : role && isStaffRole(role) ? ROLE_LABELS[role] : role ? role : null,
    unassigned_access: unassigned,
    // An API key is never told it holds a human-user-only permission (owner decision 2026-12-07).
    permissions: permissionsForActor(req.auth_context?.actor_type, role, unassigned),
  })
}
