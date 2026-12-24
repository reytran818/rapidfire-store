"use client"

import { cartSettlement } from "@lib/bag/actions"
import { getBackendUrl } from "@lib/util/backend-url"
import { CryptoOption, CryptoSessionData, SubmitResponse } from "./types"

const BACKEND_URL = getBackendUrl()

type ApiResult<T> = { ok: boolean; status: number; body: T | null; message?: string }

// Plain fetch (not the SDK) because rejection states such as 409/422 carry a
// JSON body the UI needs to read.
async function request<T>(path: string, init?: RequestInit): Promise<ApiResult<T>> {
  try {
    const response = await fetch(`${BACKEND_URL}${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        "x-publishable-api-key":
          process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY ?? "",
        ...init?.headers,
      },
    })
    const body = (await response.json().catch(() => null)) as
      | (T & { message?: string })
      | null
    return {
      ok: response.ok,
      status: response.status,
      body,
      message: body?.message,
    }
  } catch {
    return {
      ok: false,
      status: 0,
      body: null,
      message: "Could not reach the store. Check your connection and try again.",
    }
  }
}

const call = <T>(path: string, init?: RequestInit): Promise<ApiResult<T>> =>
  init?.method && !["GET", "HEAD"].includes(init.method.toUpperCase())
    ? cartSettlement.mutate(() => request<T>(path, init))
    : request<T>(path, init)

export const getOptions = () =>
  call<{ options: CryptoOption[] }>("/store/crypto/options")

export const submitTx = (sessionId: string, chain: string, txHash: string) =>
  call<SubmitResponse>(`/store/crypto/payment-sessions/${sessionId}/submit-tx`, {
    method: "POST",
    body: JSON.stringify({ chain, tx_hash: txHash }),
  })

export const selectOption = (
  sessionId: string,
  choice?: { chain: string; token: string }
) =>
  call<{ payment_session: { id: string; data: CryptoSessionData } }>(
    `/store/crypto/payment-sessions/${sessionId}/select`,
    { method: "POST", body: JSON.stringify(choice ?? {}) }
  )

export const getSession = (sessionId: string) =>
  call<{
    payment_session: {
      id: string
      verified: boolean
      data: CryptoSessionData
    }
  }>(`/store/crypto/payment-sessions/${sessionId}`)
