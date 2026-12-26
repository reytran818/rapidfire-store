"use server"

import { sdk } from "@lib/config"
import { messageOf } from "@lib/util/action-result"
import { getAuthHeaders, getCartId } from "./cookies"

export type DeliveryWindow = {
  start: string
  end: string
  day: string
  label: string
  expires_at?: string | null
  eta?: string | null
}
export type DeliveryAvailability = {
  enabled: boolean
  payment_recovery?: boolean
  payment_reselection?: boolean
  payment_renewal?: boolean
  windows: DeliveryWindow[]
  selected: DeliveryWindow | null
  message: string | null
  error?: boolean
}
export async function getDeliveryWindows(
  cartId: string,
): Promise<DeliveryAvailability> {
  try {
    return await sdk.client.fetch<DeliveryAvailability>(
      `/store/carts/${cartId}/delivery-window`,
      { headers: await getAuthHeaders(), cache: "no-store" },
    )
  } catch {
    return {
      enabled: true,
      windows: [],
      selected: null,
      message: "Delivery windows could not be loaded. Please try again.",
      error: true,
    }
  }
}
export async function selectDeliveryWindow(
  start: string,
): Promise<{ ok: boolean; message?: string }> {
  const cartId = await getCartId()
  if (!cartId)
    return {
      ok: false,
      message: "Your cart could not be found. Refresh and try again.",
    }
  try {
    await sdk.client.fetch(`/store/carts/${cartId}/delivery-window`, {
      method: "POST",
      headers: await getAuthHeaders(),
      body: { start },
    })
    return { ok: true }
  } catch (e) {
    return {
      ok: false,
      message: messageOf(
        e,
        "That window could not be reserved. Choose another window.",
      ),
    }
  }
}
export type OrderDeliveryData = {
  delivery: DeliveryWindow | null
  timeline: {
    placed: string
    paid: boolean
    out: boolean
    delivered: boolean
  } | null
}
/** The delivery window and timeline of an order, or null when they could not be read. */
export async function getOrderDelivery(
  orderId: string,
): Promise<OrderDeliveryData | null> {
  try {
    return await sdk.client.fetch<OrderDeliveryData>(
      `/store/orders/${orderId}/delivery`,
      {
        headers: await getAuthHeaders(),
        cache: "no-store",
      },
    )
  } catch {
    return null
  }
}
