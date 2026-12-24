"use server"

import { sdk } from "@lib/config"
import { withShopperIp } from "@lib/util/shopper-ip"
import { getAuthHeaders } from "./cookies"

// "Email me when it's back" for a sold-out size. A signed-in customer is watched with one tap (the store uses the
// account email); a guest gives an address and confirms it by link first. Nothing here sends mail by itself.

export type BackInStockOutcome =
  | "active"
  | "already_active"
  | "confirmation_sent"
  | "confirmation_pending"
  | "in_stock"
  | "unavailable"
  | "not_sent"
  | "alerts_off"
  | "throttled"
  | "need_email"
  | "error"

const KNOWN: string[] = [
  "active",
  "already_active",
  "confirmation_sent",
  "confirmation_pending",
  "in_stock",
  "unavailable",
  "not_sent",
  "alerts_off",
  "throttled",
]

const SIMPLE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export async function requestBackInStock(variantId: string, email?: string | null): Promise<{ outcome: BackInStockOutcome }> {
  if (!variantId || variantId.length > 80) {
    return { outcome: "unavailable" }
  }
  const auth = await getAuthHeaders()
  const signedIn = "authorization" in auth
  const address = (email ?? "").trim().toLowerCase()
  if (!signedIn && !SIMPLE_EMAIL.test(address)) {
    return { outcome: "need_email" }
  }
  try {
    const out = await withShopperIp(() =>
      sdk.client.fetch<{ outcome: BackInStockOutcome }>("/store/stock-alerts", {
        method: "POST",
        headers: signedIn ? auth : undefined,
        body: signedIn ? { variant_id: variantId } : { variant_id: variantId, email: address },
        cache: "no-store",
      })
    )
    return { outcome: KNOWN.includes(out.outcome) ? out.outcome : "error" }
  } catch (error) {
    // Error answers carry { outcome, message: outcome }; the SDK client throws with that message.
    // message-ok: compared with known outcomes, never shown
    const message = (error as { message?: string })?.message ?? ""
    return { outcome: KNOWN.includes(message) ? (message as BackInStockOutcome) : "error" }
  }
}

export async function submitStockAlertConfirm(token: string): Promise<{ ok: boolean; reason?: string }> {
  try {
    const out = await withShopperIp(() =>
      sdk.client.fetch<{ ok: boolean; outcome?: string }>("/store/stock-alerts/confirm", {
        method: "POST",
        body: { token },
        cache: "no-store",
      })
    )
    return { ok: Boolean(out.ok), reason: out.outcome }
  } catch (error) {
    // message-ok: compared with known reasons, never shown
    const message = (error as { message?: string })?.message
    return { ok: false, reason: message === "superseded" || message === "expired" ? message : "invalid" }
  }
}
