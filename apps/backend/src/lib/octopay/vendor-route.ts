import { dirname, join } from "node:path"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"

type Handler = (req: MedusaRequest, res: MedusaResponse) => Promise<unknown>

// Plugin 0.9.2 /admin routes that export AUTHENTICATE = false and authenticate themselves in a plugin middleware.
// Medusa sorts our /admin/* staff gate BEFORE that middleware, so the gate would see no actor. Each of these paths
// has an application route of the same path (src/api/admin/octopay/...) that keeps Medusa's normal admin
// authentication and delegates to the vendor handler here, so the staff gate sees the actor and enforces the
// owner-only policy (route-policy.ts, settings.edit). The vendor archive is never edited.
export const SELF_AUTHENTICATED_VENDOR_ADMIN_ROUTES = [
  "admin/octopay/status",
  "admin/octopay/main-store/cancel-key",
  "admin/octopay/main-store/copies/[id]/cancel",
  "admin/octopay/main-store/copies/[id]/refund",
] as const

export type VendorAdminRoute = (typeof SELF_AUTHENTICATED_VENDOR_ADMIN_ROUTES)[number]

/** The plugin's own api directory (what Medusa scans as `<plugin>/api`). */
export function vendorApiDir(): string {
  return join(dirname(require.resolve("@octopay/medusa/package.json")), ".medusa/server/src/api")
}

/** Load one exported method of a vendor route file. The pinned plugin exports no route handlers by name. */
export function vendorHandler(route: VendorAdminRoute, method: "GET" | "POST" | "DELETE"): Handler {
  const handler = require(join(vendorApiDir(), route, "route.js"))[method] as Handler | undefined
  if (typeof handler !== "function") {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Not found")
  }
  return handler
}

/**
 * Delegate to the vendor handler. When the plugin is not registered (no OCTOPAY_API_KEY) its bridge is absent and
 * its own route would not exist, so answer 404 exactly like an unknown route.
 */
export async function delegateToVendor(
  req: MedusaRequest,
  res: MedusaResponse,
  route: VendorAdminRoute,
  method: "GET" | "POST" | "DELETE",
) {
  try {
    req.scope.resolve("octocartBridge")
  } catch {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Not found")
  }
  return vendorHandler(route, method)(req, res)
}
