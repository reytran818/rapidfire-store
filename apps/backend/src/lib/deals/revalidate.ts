import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"

/** Subscribed by the storefront revalidation subscriber (lib/storefront-revalidation/events.ts). */
export const DEAL_CHANGED_EVENT = "deals.deal.updated"

/**
 * A deal was saved or its status changed: tell the storefront queue. The delivery sweeps the `deals` tag and the static
 * /deals page (and, through the shared `all` plan, the pages that carry the Shop-menu Deals link). The save is already
 * committed, so a failed emit is logged and never undoes it; the cache then expires on its own within minutes.
 */
export async function emitDealChanged(container: Pick<MedusaContainer, "resolve">, dealId: string): Promise<void> {
  try {
    const bus = container.resolve(Modules.EVENT_BUS) as { emit(message: { name: string; data: { id: string } }): Promise<unknown> }
    await bus.emit({ name: DEAL_CHANGED_EVENT, data: { id: dealId } })
  } catch {
    try {
      const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as { warn?: (m: string) => void }
      logger.warn?.(`[deals] storefront revalidation event not emitted for deal ${dealId}`)
    } catch {
      // No logger in this container (a unit test).
    }
  }
}
