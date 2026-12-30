import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { publicKindsOf } from "./public-kinds"

/** Subscribed by src/subscribers/shop-settings-revalidation.ts (its own subscriber: it is NOT a catalog change). */
export const SHOP_SETTINGS_CHANGED_EVENT = "shop-settings.updated"

/**
 * A setting was saved: tell the storefront queue, but only when a PUBLIC key changed (contact details, the New window, the
 * dashboard blocks, the order minimum), and say which parts, so the shop refreshes only what depends on it. An alert list,
 * an email's wording or the photo switch emits nothing. The save is committed already, so a failed emit is only logged.
 */
export async function emitShopSettingsChanged(container: Pick<MedusaContainer, "resolve">, keys: string[]): Promise<void> {
  const kinds = publicKindsOf(keys)
  if (!kinds.length) return
  try {
    const bus = container.resolve(Modules.EVENT_BUS) as { emit(message: { name: string; data: { kinds: string[] } }): Promise<unknown> }
    await bus.emit({ name: SHOP_SETTINGS_CHANGED_EVENT, data: { kinds } })
  } catch {
    try {
      ;(container.resolve(ContainerRegistrationKeys.LOGGER) as { warn?: (m: string) => void }).warn?.(
        "[shop-settings] storefront revalidation event not emitted; cached pages refresh on their own within minutes"
      )
    } catch {
      // No logger in this container (a unit test).
    }
  }
}
