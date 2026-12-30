/** Orders per page on the account orders list. */
export const ORDERS_PAGE_SIZE = 10

/**
 * Fields of the order LIST request. The list renders only the order header and each line's title, thumbnail and
 * quantity (OrderCard), so the variant, product and metadata expansions are left out. Order detail still loads everything.
 */
export const ORDER_LIST_FIELDS =
  "+id,+display_id,+created_at,+currency_code,+total,+payment_status,+fulfillment_status,*items,*items.detail"

/**
 * Units on an order line. Medusa returns `items.quantity` as null on some list reads and keeps the number on
 * `detail.quantity`, so read both; a line with neither counts as 0 rather than NaN.
 */
export function lineQuantity(item: { quantity?: number | null; detail?: { quantity?: number | null } | null }): number {
  const q = item.quantity ?? item.detail?.quantity
  return typeof q === "number" && Number.isFinite(q) ? q : 0
}

// Digits only, up to six places: a page past that is treated as page 1 rather than a huge offset.
const PAGE_PATTERN = /^\d{1,6}$/

/** Reads `?page=`. Anything that is not a positive whole number means page 1. */
export function parseOrdersPage(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? value[0] : value
  if (!raw || !PAGE_PATTERN.test(raw)) {
    return 1
  }
  const page = Number(raw)
  return page >= 1 ? page : 1
}

/** The offset the order list request starts from for a 1-based page. */
export function orderPageOffset(page: number, size: number = ORDERS_PAGE_SIZE): number {
  return (page - 1) * size
}

export type OrdersPageWindow = {
  /** The page shown: the requested one, moved back to the last page when it is past the end. */
  page: number
  pages: number
  offset: number
  /** First and last order number shown on this page (both 0 when there are no orders). */
  from: number
  to: number
  total: number
  hasPrevious: boolean
  hasNext: boolean
}

export function orderPageWindow({
  requested,
  total,
  size = ORDERS_PAGE_SIZE,
}: {
  requested: number
  total: number
  size?: number
}): OrdersPageWindow {
  const pages = Math.max(1, Math.ceil(total / size))
  const page = Math.min(Math.max(1, Math.floor(requested)), pages)
  const offset = orderPageOffset(page, size)
  const to = Math.min(total, offset + size)

  return {
    page,
    pages,
    offset,
    from: total === 0 ? 0 : offset + 1,
    to: Math.max(0, to),
    total,
    hasPrevious: page > 1,
    hasNext: page < pages,
  }
}

export type OrdersPageFetch =
  | { ok: true; orders: unknown[]; count: number }
  | { ok: false; unauthorized: boolean }

export type OrdersView<T> =
  | { kind: "signed-out" }
  | { kind: "error" }
  | { kind: "ok"; orders: T[]; paging: OrdersPageWindow }

/**
 * Loads the page the shopper asked for. A page past the end is replaced by the last page (one more read).
 * An expired sign-in is reported as `signed-out`, any other failure as `error`.
 */
export async function loadOrdersView<T>(
  requested: number,
  fetchPage: (page: number) => Promise<OrdersPageFetch>,
  size: number = ORDERS_PAGE_SIZE
): Promise<OrdersView<T>> {
  const first = await fetchPage(requested)
  if (!first.ok) {
    return { kind: first.unauthorized ? "signed-out" : "error" }
  }
  let paging = orderPageWindow({ requested, total: first.count, size })
  if (paging.page === requested) {
    return { kind: "ok", orders: first.orders as T[], paging }
  }
  const last = await fetchPage(paging.page)
  if (!last.ok) {
    return { kind: last.unauthorized ? "signed-out" : "error" }
  }
  paging = orderPageWindow({ requested: paging.page, total: last.count, size })
  return { kind: "ok", orders: last.orders as T[], paging }
}
