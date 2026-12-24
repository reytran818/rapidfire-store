import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys, InventoryEvents, OrderWorkflowEvents } from "@medusajs/framework/utils"
import { reconcileLevel, type LevelKey } from "../lib/inventory/ledger"
import { rowsOf } from "../lib/inventory/ledger-store"
import { dbOf, settleLevelById, settleOrder, storeOf } from "../lib/inventory/settle"

// Feeds the inventory movement ledger (src/lib/inventory). Stock events carry
// only an id, so the handler reads the live level and records the difference
// against the ledger's last row; it is safe to run twice for one change.
//
// The generic handler waits a moment before it reads: the handlers that know
// more (the admin-request hook that knows the user, the return-received handler
// that knows the order) run first and the generic one then finds nothing left
// to explain.

const SETTLE_DELAY_MS = Number(process.env.INVENTORY_LEDGER_SETTLE_MS ?? 1500)

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export default async function inventoryLedgerSubscriber({
  event,
  container,
}: SubscriberArgs<{ id?: string; order_id?: string; return_id?: string }>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as { warn(m: string): void }
  try {
    const data = event.data ?? {}
    switch (event.name) {
      case OrderWorkflowEvents.RETURN_RECEIVED: {
        if (data.order_id) {
          await settleOrder(container, data.order_id, { reason: "return_restock", ref: data.return_id ?? null })
        }
        return
      }
      case InventoryEvents.INVENTORY_LEVEL_CREATED: {
        if (data.id) await settleLevelById(container, data.id, { created: true })
        return
      }
      case InventoryEvents.INVENTORY_LEVEL_UPDATED: {
        if (!data.id) return
        if (SETTLE_DELAY_MS > 0) await sleep(SETTLE_DELAY_MS)
        await settleLevelById(container, data.id)
        return
      }
      default: {
        // reservation-item.created / updated / deleted: reconcile the level it belongs to.
        if (!data.id) return
        if (SETTLE_DELAY_MS > 0) await sleep(SETTLE_DELAY_MS)
        const [row] = rowsOf(
          await dbOf(container).raw(`select inventory_item_id, location_id from reservation_item where id = ?`, [data.id])
        )
        if (row) await reconcileLevel(storeOf(container), row as LevelKey)
      }
    }
  } catch (error) {
    // A missed event is caught by the periodic reconcile job; never break the event bus.
    logger.warn(`[inventory-ledger] event ${event.name} not recorded: ${(error as Error).message}`)
  }
}

export const config: SubscriberConfig = {
  event: [
    InventoryEvents.INVENTORY_LEVEL_CREATED,
    InventoryEvents.INVENTORY_LEVEL_UPDATED,
    InventoryEvents.RESERVATION_ITEM_CREATED,
    InventoryEvents.RESERVATION_ITEM_UPDATED,
    InventoryEvents.RESERVATION_ITEM_DELETED,
    OrderWorkflowEvents.RETURN_RECEIVED,
  ],
  context: { subscriberId: "inventory-ledger" },
}
