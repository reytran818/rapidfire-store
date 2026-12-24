import type { AuthenticatedMedusaRequest } from "@medusajs/framework/http"
import { roleOf } from "../staff/role-lookup"

export function hasDataRequestRole(role: string | null | undefined): boolean {
  return role === "owner" || role === "manager"
}

// This privacy surface requires an assigned human role, even when the broader legacy or API-key gate has
// full access. The brief explicitly grants it to owner and manager, so rollout exceptions do not apply here.
export async function dataRequestAccess(req: AuthenticatedMedusaRequest): Promise<boolean> {
  return req.auth_context?.actor_type === "user" && hasDataRequestRole(await roleOf(req.scope, req.auth_context.actor_id))
}
