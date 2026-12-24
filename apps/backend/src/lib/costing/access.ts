import type { MedusaRequest } from "@medusajs/framework/http"
import { userIdOf } from "../staff/http"
import { roleOf } from "../staff/role-lookup"
import { type Permission, roleCan } from "../staff/roles"

/**
 * Whether the signed-in staff user may do `permission`. The route gate already decided the route; this decides what a
 * route may SHOW (a manager sees the total running cost, not what each person is paid). API keys and unknown callers
 * get false, so the stricter view is the default.
 */
export async function callerCan(req: MedusaRequest, permission: Permission): Promise<boolean> {
  const userId = userIdOf(req as never)
  if (!userId) return false
  return roleCan(await roleOf(req.scope, userId), permission)
}
