import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { STAFF_ACTION_TEMPLATE } from "../../modules/email/templates"
import { loadEmailRuntimeConfig } from "../email/config"
import { recipientsFor } from "../email/recipients"
import { POOL_STOCK_CART_RESOURCE, UNAVAILABLE_PRODUCT_CART_RESOURCE } from "../email/staff-alerts"
import { problemNames, type PoolProblem } from "./pool-stock-core"

// Staff alerts for shared-pool stock go through the existing staff-action route: the event
// `crypto-payment.staff-action-required` (subscriber crypto-staff-action-email.ts, emailed to STAFF_ALERT_EMAILS and
// idempotent per kind, order or cart, and recipient) plus a greppable log line. Ids, product names and unit counts
// only: no customer data.

export const ORDER_POOL_OVERSOLD_KIND = "order_pool_oversold"
export const PAID_CART_NOT_PLACED_KIND = "paid_cart_stock_not_placed"
export const PAID_CART_UNAVAILABLE_PRODUCT_KIND = "paid_cart_unavailable_product"

const STAFF_ACTION_EVENT_NAME = "crypto-payment.staff-action-required"

type Resolver = Pick<MedusaContainer, "resolve">

export function warnLine(container: Resolver, message: string) {
  try {
    ;(container.resolve(ContainerRegistrationKeys.LOGGER) as { warn?: (m: string) => void } | undefined)?.warn?.(message)
  } catch {
    // No logger in this container (a unit test): nothing to write.
  }
}

/** "Blue Dream (inventory item iitem_1): needs 49, 48 available" for each problem. A weight pool counts half-grams. */
export function describeProblems(problems: PoolProblem[]): string {
  return problems
    .map((p) => `${problemNames([p])} (inventory item ${p.inventory_item_id}): needs ${p.demand}, ${p.available} available`)
    .join("; ")
}

const ONCE_TTL_SECONDS = 7 * 24 * 3600
// The pool-stock kinds keep their original key; the unavailable-product kind has its own so one never silences the other.
const onceKey = (id: string, kind?: string) =>
  kind === PAID_CART_UNAVAILABLE_PRODUCT_KIND ? `unavailable-product:alerted:${id}` : `pool-stock:alerted:${id}`

type Cache = { get(key: string): Promise<unknown>; set(key: string, data: unknown, ttl?: number): Promise<unknown> }

function cacheOf(container: Resolver): Cache | null {
  try {
    return (container.resolve(Modules.CACHE) as Cache | undefined) ?? null
  } catch {
    return null
  }
}

/** True when staff email can go out at all: a provider other than "none" and at least one STAFF_ALERT_EMAILS recipient. */
function emailIsOn(): boolean {
  try {
    const config = loadEmailRuntimeConfig()
    return config.provider !== "none" && recipientsFor(config, "action_needed").length > 0
  } catch {
    return false
  }
}

/** True when a sent or pending alert email for this cart is on the notification rows. A failed row does not count. */
async function emailOnRecord(container: Resolver, resourceId: string, resourceType: string = POOL_STOCK_CART_RESOURCE): Promise<boolean> {
  try {
    const notifications = container.resolve(Modules.NOTIFICATION) as {
      listNotifications?: (f: Record<string, unknown>, c?: Record<string, unknown>) => Promise<unknown[]>
    }
    const rows = await notifications.listNotifications?.(
      { resource_type: resourceType, resource_id: resourceId, template: STAFF_ACTION_TEMPLATE, status: ["pending", "success"] },
      { take: 1 }
    )
    return (rows?.length ?? 0) > 0
  } catch {
    return false
  }
}

async function markerOnRecord(container: Resolver, resourceId: string, kind?: string): Promise<boolean> {
  try {
    return !!(await cacheOf(container)?.get(onceKey(resourceId, kind)))
  } catch {
    return false
  }
}

/**
 * Emits the staff-action event. With `once` set, a retried completion does not repeat the alert:
 *  - email ON (a provider and staff recipients): only a sent or pending alert email on the notification rows decides. Without
 *    one (the hourly cap was hit, the send failed, nothing went out yet) the event is emitted again on every retry so the email can
 *    still go; the cache marker then only keeps the LOG line to one;
 *  - email OFF: nothing can be mailed, so the cache marker (Redis in production, 7 days; per process without Redis) decides and
 *    keeps both the log line and the event to once per cart.
 * The marker never stops an email. Returns false (after logging) when it could not be emitted; never throws.
 */
export async function alertStaff(
  container: Resolver,
  payload: { kind: typeof ORDER_POOL_OVERSOLD_KIND | typeof PAID_CART_NOT_PLACED_KIND | typeof PAID_CART_UNAVAILABLE_PRODUCT_KIND; cart_id: string | null; order_id: string | null; reason: string },
  logLine: string,
  options: { once?: string } = {}
): Promise<boolean> {
  let logged = false
  if (options.once) {
    const marker = await markerOnRecord(container, options.once, payload.kind)
    if (emailIsOn()) {
      if (await emailOnRecord(container, options.once, payload.kind === PAID_CART_UNAVAILABLE_PRODUCT_KIND ? UNAVAILABLE_PRODUCT_CART_RESOURCE : POOL_STOCK_CART_RESOURCE)) {
        return true
      }
      logged = marker
    } else if (marker) {
      return true
    }
  }
  if (!logged) {
    warnLine(container, logLine)
  }
  try {
    const bus = container.resolve(Modules.EVENT_BUS) as { emit(e: { name: string; data: Record<string, unknown> }): Promise<unknown> }
    await bus.emit({ name: STAFF_ACTION_EVENT_NAME, data: { ...payload, payment_session_id: null } })
    if (options.once) {
      await cacheOf(container)?.set(onceKey(options.once, payload.kind), true, ONCE_TTL_SECONDS).catch(() => undefined)
    }
    return true
  } catch (error) {
    warnLine(container, `[pool-stock] staff alert (${payload.kind}) could not be emitted: ${(error as Error).message}`)
    return false
  }
}
