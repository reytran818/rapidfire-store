"use server"

import { sdk } from "@lib/config"
import medusaError from "@lib/util/medusa-error"
import { messageOf } from "@lib/util/action-result"
import { getAuthHeaders, getCacheOptions } from "./cookies"
import { HttpTypes } from "@medusajs/types"
import { ORDER_LIST_FIELDS, ORDERS_PAGE_SIZE, orderPageOffset, type OrdersPageFetch } from "@lib/util/order-paging"

// action-throws-ok: read for server components, which render the error boundary
/**
 * The order, or null when there is none. Any other failure throws: right after ordering the page holds the only payment
 * instructions, and "Page not found" would tell the customer that there is no order.
 */
export const retrieveOrder = async (id: string) => {
  const headers = {
    ...(await getAuthHeaders()),
  }

  // Staff ship an order from the admin, which never revalidates this tag: re-read after 30 s so the tracking link
  // appears on the order page and the confirmation page without waiting for a customer action.
  const next = {
    ...(await getCacheOptions("orders")),
    revalidate: 30,
  }

  return sdk.client
    .fetch<HttpTypes.StoreOrderResponse>(`/store/orders/${id}`, {
      method: "GET",
      query: {
        fields:
          "*payment_collections,*payment_collections.payments,*items,*items.metadata,*items.variant,*items.product,*credit_lines",
      },
      headers,
      next,
      cache: "force-cache",
    })
    .then(({ order }) => order)
    .catch((err) => (err?.status === 404 ? null : medusaError(err)))
}

export type OrderTracking = { number: string | null; url: string; carrier: string | null }

/**
 * Tracking links of an order's shipments. The store order API returns whole fulfillment rows (staff ids, provider data)
 * and no labels, so the backend serves an allow-listed list at /store/orders/:id/tracking. Never throws: no list is
 * shown when it cannot be read. Re-read every 30 s because the admin never revalidates the order cache.
 */
export const retrieveOrderTracking = async (id: string): Promise<OrderTracking[]> => {
  return sdk.client
    .fetch<{ tracking: OrderTracking[] }>(`/store/orders/${id}/tracking`, {
      method: "GET",
      next: { revalidate: 30 },
      cache: "force-cache",
    })
    .then(({ tracking }) => (Array.isArray(tracking) ? tracking : []))
    .catch(() => [])
}

// action-throws-ok: read for server components, which render the error boundary
export const listOrders = async (
  limit: number = 10,
  offset: number = 0,
  filters?: Record<string, unknown>
) => {
  const headers = {
    ...(await getAuthHeaders()),
  }

  const next = {
    ...(await getCacheOptions("orders")),
  }

  return sdk.client
    .fetch<HttpTypes.StoreOrderListResponse>(`/store/orders`, {
      method: "GET",
      query: {
        limit,
        offset,
        order: "-created_at",
        fields: ORDER_LIST_FIELDS,
        ...filters,
      },
      headers,
      next,
      cache: "force-cache",
    })
    .then(({ orders }) => orders)
    .catch((err) => medusaError(err))
}

/**
 * One page of the signed-in customer's orders for the account orders list, with the total count for paging.
 * Never throws: an expired sign-in (401/403) is `unauthorized`, any other failure is a plain `ok: false`.
 */
export const listOrdersPage = async (
  page: number,
  size: number = ORDERS_PAGE_SIZE
): Promise<OrdersPageFetch & { orders?: HttpTypes.StoreOrder[] }> => {
  const headers = {
    ...(await getAuthHeaders()),
  }

  const next = {
    ...(await getCacheOptions("orders")),
  }

  return sdk.client
    .fetch<HttpTypes.StoreOrderListResponse>(`/store/orders`, {
      method: "GET",
      query: {
        limit: size,
        offset: orderPageOffset(page, size),
        order: "-created_at",
        fields: ORDER_LIST_FIELDS,
      },
      headers,
      next,
      cache: "force-cache",
    })
    .then(({ orders, count }) => ({ ok: true as const, orders, count }))
    .catch((err: unknown) => {
      const status = (err as { status?: unknown })?.status
      return { ok: false as const, unauthorized: status === 401 || status === 403 }
    })
}

export const createTransferRequest = async (
  state: {
    success: boolean
    error: string | null
    order: HttpTypes.StoreOrder | null
  },
  formData: FormData
): Promise<{
  success: boolean
  error: string | null
  order: HttpTypes.StoreOrder | null
}> => {
  const id = formData.get("order_id") as string

  if (!id) {
    return { success: false, error: "Order ID is required", order: null }
  }

  const headers = await getAuthHeaders()

  return await sdk.store.order
    .requestTransfer(
      id,
      {},
      {
        fields: "id, email",
      },
      headers
    )
    .then(({ order }) => ({ success: true, error: null, order }))
    .catch((err) => ({ success: false, error: messageOf(err), order: null }))
}

export const acceptTransferRequest = async (id: string, token: string) => {
  const headers = await getAuthHeaders()

  return await sdk.store.order
    .acceptTransfer(id, { token }, {}, headers)
    .then(({ order }) => ({ success: true, error: null, order }))
    .catch((err) => ({ success: false, error: messageOf(err), order: null }))
}

export const declineTransferRequest = async (id: string, token: string) => {
  const headers = await getAuthHeaders()

  return await sdk.store.order
    .declineTransfer(id, { token }, {}, headers)
    .then(({ order }) => ({ success: true, error: null, order }))
    .catch((err) => ({ success: false, error: messageOf(err), order: null }))
}
