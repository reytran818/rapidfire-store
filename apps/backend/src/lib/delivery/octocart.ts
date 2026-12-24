import { dirname, join } from "node:path"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { withDeliveryPayment } from "./routes"

// The pinned plugin does not export route handlers. Keep its authenticated,
// exact-body route intact and load it only when its bridge is registered.
export async function octocartDeliveryPayment(
  req: MedusaRequest,
  res: MedusaResponse,
  route: "review" | "payment-session",
) {
  try {
    req.scope.resolve("octocartBridge")
  } catch {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Not found")
  }
  const handler = require(
    join(
      dirname(require.resolve("@octopay/medusa/package.json")),
      `.medusa/server/src/api/store/octocart/${route}/route.js`,
    ),
  ).POST as (req: MedusaRequest, res: MedusaResponse) => Promise<unknown>
  return withDeliveryPayment(req, "cart", () => handler(req, res))
}
