import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { Db } from "../search/db"

/** The shared Postgres connection (a Knex instance). */
export function dbOf(container: MedusaContainer): Db {
  return container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as unknown as Db
}

export const ORDER_FRESH_MS = 48 * 3_600_000

/**
 * Checks a `purchase` claim against the real order: it must exist and be recent.
 * The value and currency come from the order itself, never from the browser.
 */
export function orderVerifier(container: MedusaContainer, now: () => Date = () => new Date()) {
  return async (orderId: string): Promise<{ value: number; currency_code: string } | null> => {
    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({
      entity: "order",
      fields: ["id", "total", "currency_code", "created_at", "status"],
      filters: { id: orderId },
    })
    const order = data?.[0] as { total?: unknown; currency_code?: string; created_at?: string | Date; status?: string } | undefined
    if (!order || !order.created_at || order.status === "canceled") {
      return null
    }
    if (now().getTime() - new Date(order.created_at).getTime() > ORDER_FRESH_MS) {
      return null
    }
    const value = Number(order.total)
    return {
      value: Number.isFinite(value) ? Math.round(value * 100) / 100 : 0,
      currency_code: String(order.currency_code ?? "usd").toUpperCase().slice(0, 3),
    }
  }
}
