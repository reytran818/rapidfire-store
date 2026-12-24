import type { MedusaNextFunction, MedusaRequest, MedusaResponse, MiddlewareRoute } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { reconcileLevel, type LevelKey } from "./ledger"
import { rowsOf } from "./ledger-store"
import { dbOf, settleItems, settleOrder, storeOf } from "./settle"
import { targetsFromRequest } from "./request-targets"

// Records WHO changed stock when staff use the core admin screens. The core
// routes emit events that carry no user, so after a successful stock-related
// admin request we reconcile the affected levels once, with the signed-in user
// as the actor. If the event subscriber is faster the row simply has no actor
// (the subscriber waits a moment so this one usually wins).

async function settleFromRequest(req: MedusaRequest) {
  const actor = (req as { auth_context?: { actor_id?: string } }).auth_context?.actor_id ?? null
  const targets = targetsFromRequest(req.method, req.originalUrl ?? req.url, req.body)
  const scope = req.scope
  const context = { source: "event" as const, actor_id: actor, ...(targets.reason ? { reason: targets.reason } : {}) }

  if (targets.reservation_id) {
    const db = dbOf(scope)
    const [row] = rowsOf(
      await db.raw(`select inventory_item_id, location_id from reservation_item where id = ?`, [targets.reservation_id])
    )
    if (row) await reconcileLevel(storeOf(scope), row as LevelKey, context)
  }
  if (targets.item_ids.length) {
    await settleItems(scope, targets.item_ids, context)
  }
  if (targets.order_id) {
    await settleOrder(scope, targets.order_id, context)
  }
  if (targets.return_id) {
    const db = dbOf(scope)
    const [row] = rowsOf(await db.raw(`select order_id from "return" where id = ?`, [targets.return_id]))
    if (row?.order_id) {
      await settleOrder(scope, row.order_id as string, { ...context, reason: "return_restock", ref: targets.return_id })
    }
  }
}

/** Express middleware: after the response is sent, attribute any stock change to the signed-in user. */
export function captureStockActor(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  res.once("finish", () => {
    if (res.statusCode >= 400) return
    settleFromRequest(req).catch((error) => {
      try {
        const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as { warn(m: string): void }
        logger.warn(`[inventory-ledger] could not attribute a stock change: ${(error as Error).message}`)
      } catch {
        // nothing more to do
      }
    })
  })
  next()
}

/** Route list spread into src/api/middlewares.ts. */
export const inventoryLedgerRoutes: MiddlewareRoute[] = [
  { method: ["POST", "DELETE"], matcher: "/admin/inventory-items*", middlewares: [captureStockActor] },
  { method: ["POST", "DELETE"], matcher: "/admin/reservations*", middlewares: [captureStockActor] },
  { method: ["POST"], matcher: "/admin/orders/:id/fulfillments*", middlewares: [captureStockActor] },
  { method: ["POST"], matcher: "/admin/orders/:id/cancel", middlewares: [captureStockActor] },
  { method: ["POST"], matcher: "/admin/returns/:id/*", middlewares: [captureStockActor] },
]
