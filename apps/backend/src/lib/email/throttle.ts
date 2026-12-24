import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { ResolverContainer } from "./send"

// Per-recipient send limits, counted from the notification module's own rows
// (every email we send is one row with `to`, `template` and `created_at`), so
// the counts are shared by every Medusa process and survive restarts.
//
// Limits only ever apply where an attacker can trigger mail for free:
//  - password reset / claim links (anyone can request one for any address);
//  - order confirmations and staff new-order alerts for UNPAID Cash App orders
//    (placing one costs nothing). A paid order's emails are never throttled.
// If counting fails the email is sent (a counter problem must not drop mail).

export const HOUR_MS = 60 * 60_000

export const THROTTLES = {
  /** Reset / claim emails per recipient per hour. */
  accountLinkPerRecipient: 3,
  /** Unpaid Cash App order confirmations per recipient per hour. */
  unpaidOrderConfirmationPerRecipient: 5,
  /** Staff new-order alerts per staff recipient per hour before unpaid Cash App alerts pause. */
  staffNewOrderPerRecipient: 60,
  /** "Paid cart not placed" stock alerts per staff recipient per hour (anyone can provoke one); the rest are logged only. */
  paidCartNotPlacedPerRecipient: 10,
  /** "Paid cart holds an unavailable product" alerts per staff recipient per hour; the rest are logged only. */
  paidCartUnavailableProductPerRecipient: 10,
} as const

type NotificationLister = {
  listNotifications?: (
    filters: Record<string, unknown>,
    config?: Record<string, unknown>
  ) => Promise<Array<{ id: string }>>
}

type Logger = { warn(m: string): void }

/**
 * How many emails with one of `templates` went to `to` since `sinceMs`, up to
 * `cap` (counting stops there). Failed sends are not counted. Returns 0 when
 * the module cannot be queried.
 */
export async function countRecentEmails(
  container: ResolverContainer,
  args: { to: string; templates: string[]; sinceMs: number; cap: number; resourceType?: string }
): Promise<number> {
  try {
    const notifications = container.resolve(Modules.NOTIFICATION) as NotificationLister
    if (typeof notifications.listNotifications !== "function") {
      return 0
    }
    const rows = await notifications.listNotifications(
      {
        to: args.to.trim().toLowerCase(),
        template: args.templates,
        ...(args.resourceType ? { resource_type: args.resourceType } : {}),
        status: ["pending", "success"],
        created_at: { $gte: new Date(args.sinceMs) },
      },
      { select: ["id"], take: args.cap }
    )
    return rows.length
  } catch (error) {
    try {
      ;(container.resolve(ContainerRegistrationKeys.LOGGER) as Logger).warn(
        `[email] could not count recent emails, not throttling: ${(error as Error).message}`
      )
    } catch {
      // no logger
    }
    return 0
  }
}

/**
 * How many emails with one of `templates` went to `to` since `sinceMs` for a resource OTHER than `resourceId`
 * (the same person's other carts, orders ...). Used so a person with several abandoned carts gets one reminder a
 * day, while the two reminders for one cart are spaced by their own delays. Returns 0 when the module cannot be
 * queried.
 */
export async function countRecentEmailsForOtherResources(
  container: ResolverContainer,
  args: { to: string; templates: string[]; sinceMs: number; resourceId: string }
): Promise<number> {
  try {
    const notifications = container.resolve(Modules.NOTIFICATION) as NotificationLister
    if (typeof notifications.listNotifications !== "function") {
      return 0
    }
    const rows = (await notifications.listNotifications(
      {
        to: args.to.trim().toLowerCase(),
        template: args.templates,
        status: ["pending", "success"],
        created_at: { $gte: new Date(args.sinceMs) },
      },
      { select: ["id", "resource_id"], take: 50 }
    )) as Array<{ id: string; resource_id?: string | null }>
    return rows.filter((r) => r.resource_id !== args.resourceId).length
  } catch {
    return 0
  }
}

/** True when `to` already got `limit` emails of these templates in the last hour. */
export async function overHourlyLimit(
  container: ResolverContainer,
  args: { to: string; templates: string[]; limit: number; now?: number }
): Promise<{ over: boolean; count: number }> {
  const count = await countRecentEmails(container, {
    to: args.to,
    templates: args.templates,
    sinceMs: (args.now ?? Date.now()) - HOUR_MS,
    cap: args.limit,
  })
  return { over: count >= args.limit, count }
}

/** Hour bucket for once-per-hour idempotency keys. */
export function hourBucket(now = Date.now()): string {
  return new Date(Math.floor(now / HOUR_MS) * HOUR_MS).toISOString().slice(0, 13)
}
