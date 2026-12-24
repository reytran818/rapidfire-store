import type { AuthenticatedMedusaRequest } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"

/** The admin user behind a request (admin routes are authenticated by default). */
export function actorId(req: AuthenticatedMedusaRequest): string {
  const id = req.auth_context?.actor_id
  if (!id || req.auth_context?.actor_type !== "user") {
    throw new MedusaError(MedusaError.Types.UNAUTHORIZED, "Only admin users can do this")
  }
  return id
}
