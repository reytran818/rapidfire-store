"use server"

import { sdk } from "@lib/config"
import { revalidateTag } from "next/cache"
import { getAuthHeaders, getCacheTag } from "./cookies"
import { messageOf } from "@lib/util/action-result"

export type LoyaltyEntry = {
  id?: string
  points?: number
  amount?: number
  type?: string
  reason?: string
  label?: string
  description?: string
  delta_credit_cents?: number
  order_display_id?: string | null
  created_at?: string
}

export type LoyaltyProgram = {
  enabled: boolean
  min_order_cents: number
  max_percent: number
  hold_days: number
  tiers: Array<{ from_cents: number; rate_percent: number }>
}

export type PendingEarning = {
  id: string
  amount_cents: number
  order_display_id: string | null
  release_at: string | null
}

export type Loyalty = {
  points_balance: number
  store_credit_cents: number
  /** Spendable now: balance less credit set aside on bags, and 0 while a refund adjustment is owed. */
  available_cents: number
  /** Earned, still inside the hold period. */
  pending_cents: number
  reserved_cents: number
  clawback_cents: number
  tier: string | null
  program: LoyaltyProgram
  recent_entries: LoyaltyEntry[]
  pending_entries: PendingEarning[]
}

/**
 * GET /store/customers/me/loyalty. Returns null on any failure, so the account page simply hides the rewards panel
 * until the endpoint answers. Balances show whether or not the programme is on.
 */
export const retrieveLoyalty = async (): Promise<Loyalty | null> => {
  const authHeaders = await getAuthHeaders()

  if (!("authorization" in authHeaders)) {
    return null
  }

  try {
    const body = await sdk.client.fetch<Partial<Loyalty>>(
      "/store/customers/me/loyalty",
      {
        method: "GET",
        headers: authHeaders,
        cache: "no-store",
      }
    )

    const balance = Number(body.store_credit_cents ?? 0)

    return {
      points_balance: Number(body.points_balance ?? 0),
      store_credit_cents: balance,
      available_cents: Number(body.available_cents ?? balance),
      pending_cents: Number(body.pending_cents ?? 0),
      reserved_cents: Number(body.reserved_cents ?? 0),
      clawback_cents: Number(body.clawback_cents ?? 0),
      tier: body.tier ?? null,
      program: {
        enabled: body.program?.enabled === true,
        min_order_cents: Number(body.program?.min_order_cents ?? 0),
        max_percent: Number(body.program?.max_percent ?? 100),
        hold_days: Number(body.program?.hold_days ?? 0),
        tiers: Array.isArray(body.program?.tiers) ? body.program.tiers : [],
      },
      recent_entries: Array.isArray(body.recent_entries)
        ? body.recent_entries
        : [],
      pending_entries: Array.isArray(body.pending_entries)
        ? body.pending_entries
        : [],
    }
  } catch {
    return null
  }
}

// ----- store credit on the cart ---------------------------------------------------------------------------------------

export type CartStoreCredit = {
  /** The read changed cart credit and payment totals. */
  cart_repaired: boolean
  /** The programme is on. Off: nothing is shown in the bag. */
  enabled: boolean
  signed_in: boolean
  applied_cents: number
  /** Most that can be used on this cart now. */
  max_cents: number
  available_cents: number
  balance_cents: number
  reason: string | null
  min_order_cents: number
  max_percent: number
  /** Cash back this cart earns once paid (cents), when the programme is on. */
  earn_cents: number
  earn_rate_percent: number
}

export type StoreCreditResult =
  | { ok: true; state: CartStoreCredit }
  | { ok: false; message: string }

const STORE_CREDIT_FALLBACK = "Store credit could not be updated"

async function revalidateCart() {
  revalidateTag(await getCacheTag("carts"))
  revalidateTag(await getCacheTag("fulfillment"))
}

/**
 * The cart's store-credit position (and a server-side repair of credit that no longer fits the cart). Null when the
 * backend does not answer, so the bag simply shows no control.
 */
export async function getCartStoreCredit(cartId: string): Promise<CartStoreCredit | null> {
  try {
    const body = await sdk.client.fetch<{ store_credit: CartStoreCredit }>(
      `/store/carts/${cartId}/store-credit`,
      { method: "GET", headers: { ...(await getAuthHeaders()) }, cache: "no-store" }
    )
    if (body.store_credit.cart_repaired) await revalidateCart()
    return body.store_credit
  } catch {
    return null
  }
}

/** Use store credit on the cart: `amountCents` null means as much as allowed (the server clamps every amount). */
export async function applyCartStoreCredit(cartId: string, amountCents: number | null): Promise<StoreCreditResult> {
  try {
    const body = await sdk.client.fetch<{ store_credit: CartStoreCredit }>(
      `/store/carts/${cartId}/store-credit`,
      {
        method: "POST",
        headers: { ...(await getAuthHeaders()) },
        body: amountCents === null ? { all: true } : { amount_cents: Math.round(amountCents) },
        cache: "no-store",
      }
    )
    await revalidateCart()
    return { ok: true, state: body.store_credit }
  } catch (error) {
    return { ok: false, message: messageOf(error, STORE_CREDIT_FALLBACK) }
  }
}

export async function removeCartStoreCredit(cartId: string): Promise<StoreCreditResult> {
  try {
    const body = await sdk.client.fetch<{ store_credit: CartStoreCredit }>(
      `/store/carts/${cartId}/store-credit`,
      { method: "DELETE", headers: { ...(await getAuthHeaders()) }, cache: "no-store" }
    )
    await revalidateCart()
    return { ok: true, state: body.store_credit }
  } catch (error) {
    return { ok: false, message: messageOf(error, STORE_CREDIT_FALLBACK) }
  }
}
