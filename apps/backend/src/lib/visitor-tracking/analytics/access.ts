import type { AuthenticatedMedusaRequest } from "@medusajs/framework/http"
import { roleOf } from "../../staff/role-lookup"

export const analyticsRoleAllowed = (role: string | null | undefined) => role === "owner" || role === "manager"

/** A staff permission still applies in the shared gate. This additional check refuses legacy/full and API keys. */
export async function canReadAnalytics(req: AuthenticatedMedusaRequest): Promise<boolean> {
  if (req.auth_context?.actor_type !== "user" || !req.auth_context.actor_id) return false
  return analyticsRoleAllowed(await roleOf(req.scope, req.auth_context.actor_id, true))
}
