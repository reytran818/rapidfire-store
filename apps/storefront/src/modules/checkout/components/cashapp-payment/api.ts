import { getBackendUrl } from "@lib/util/backend-url"
import { CashAppOrderView } from "./types"

const BACKEND_URL = getBackendUrl()

type ApiResult<T> = { ok: boolean; status: number; body: T | null; message?: string }

async function call<T>(path: string, init?: RequestInit): Promise<ApiResult<T>> {
  try {
    const response = await fetch(`${BACKEND_URL}${path}`, {
      ...init,
      cache: "no-store",
      headers: {
        "content-type": "application/json",
        "x-publishable-api-key": process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY ?? "",
        ...init?.headers,
      },
    })
    const body = (await response.json().catch(() => null)) as (T & { code?: string; message?: string }) | null
    return { ok: response.ok, status: response.status, body, message: response.status >= 400 && response.status < 500 && body?.code === "shopper_refusal" && typeof body.message === "string" ? body.message : undefined }
  } catch {
    return {
      ok: false,
      status: 0,
      body: null,
      message: "Could not reach the store. Check your connection and try again.",
    }
  }
}

/**
 * Cash App instructions and status for a placed order (the order id is the secret, as in Medusa).
 * `signal` lets the caller's deadline stop the request; an aborted read answers status 0 like any failed read.
 */
export const getCashAppOrder = (orderId: string, signal?: AbortSignal) =>
  call<{ cashapp: CashAppOrderView }>(
    `/store/cashapp/orders/${encodeURIComponent(orderId)}`,
    signal ? { signal } : undefined
  )

/**
 * "I've paid": only helps staff match the payment; it never marks anything paid. No deadline on purpose: a POST that
 * timed out may still have reached the server, and the shopper must not be told it failed when it did not.
 */
export const reportCashAppPaid = (orderId: string, cashappName: string) =>
  call<{ reported: boolean; cashapp: CashAppOrderView | null }>(
    `/store/cashapp/orders/${encodeURIComponent(orderId)}/report`,
    { method: "POST", body: JSON.stringify({ cashapp_name: cashappName }) }
  )
