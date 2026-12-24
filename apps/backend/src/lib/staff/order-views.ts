// Which orders the Order tools page lists. Medusa's order list has no usable fulfilment-status filter (the status is
// computed from fulfillments, not a column), so the route reads newest-first pages of open orders and keeps the ones in
// the chosen view, up to a scan cap. Pure view rules here so they are tested.

import { isLegacyOrder } from "../email/order-view"

export const ORDER_VIEWS = ["fulfil", "ship", "open"] as const
export type OrderView = (typeof ORDER_VIEWS)[number]

export function isOrderView(value: unknown): value is OrderView {
  return typeof value === "string" && (ORDER_VIEWS as readonly string[]).includes(value)
}

type ViewOrder = {
  status?: string | null
  fulfillment_status?: string | null
  custom_display_id?: unknown
  metadata?: Record<string, unknown> | null
  items?: Array<{
    quantity?: unknown
    detail?: { quantity?: unknown; fulfilled_quantity?: unknown } | null
  }> | null
  fulfillments?: Array<{ shipped_at?: unknown; canceled_at?: unknown }> | null
}

/**
 * Imported history (server-only facts, never `legacy_*` metadata alone): the importer maps every unshipped old status to
 * Medusa `pending` with no fulfillments, so such an order would look "waiting to be fulfilled" and fulfilling it would
 * move stock (rule 5). It is never listed and never acted on here.
 */
export const isImportedHistory = (order: Pick<ViewOrder, "custom_display_id" | "metadata">): boolean =>
  isLegacyOrder(order as Parameters<typeof isLegacyOrder>[0])

/** The same rule from already-extracted facts (the order actions keep the two legacy keys, not the whole customer-readable bag). */
export function isImportedFacts(custom: unknown, legacyId: unknown, legacyNumber: unknown): boolean {
  const text = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim())
  // Same three-way agreement as isLegacyOrder: the old number, its id, and a custom display id equal to that number.
  return text(custom) !== "" && typeof legacyId === "string" && legacyId.trim() !== "" && text(legacyNumber) === text(custom)
}

export const IMPORTED_HISTORY_MESSAGE = "Imported history, nothing to do"

export function inView(view: OrderView, order: ViewOrder): boolean {
  if (order.status !== "pending" || isImportedHistory(order)) {
    return false
  }
  if (view === "open") {
    return true
  }
  // Aggregate shipped/delivered states take precedence even while other items still need work.
  // Match the quantities used by the fulfil action and the active fulfillments used by the ship action.
  if (view === "fulfil") {
    return (order.items ?? []).some((item) =>
      Number(item.detail?.quantity ?? item.quantity ?? 0) > Number(item.detail?.fulfilled_quantity ?? 0)
    )
  }
  return (order.fulfillments ?? []).some((fulfillment) => !fulfillment.shipped_at && !fulfillment.canceled_at)
}

export const SCAN_CAP = 600
export const SCAN_PAGE = 100

/**
 * Rows of a Medusa list-workflow result. The installed query layer answers a plain array when the call carries no
 * pagination and `{ rows, metadata }` once `skip` (or `cursor`) is present; Medusa's own getOrdersListWorkflow reads both
 * the same way. Anything else is no rows, never a crash.
 */
export function listRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) {
    return result as T[]
  }
  const rows = (result as { rows?: unknown } | null | undefined)?.rows
  return Array.isArray(rows) ? (rows as T[]) : []
}
