"use server"

import { cookies } from "next/headers"
import { sdk } from "@lib/config"
import { withShopperIp } from "@lib/util/shopper-ip"
import { getAuthHeaders } from "./cookies"

export type Offer = {
  sender: number
  friend: number
  minimum: number
  hold: number
  window: number
  monthly: number
  lifetime: number
}

export type FriendAccount = {
  code: string
  terms: Offer
  balance: number
  available: number
  // `date` is when the step happened (for a taken back row: when it was earned); `release` is only the day a held reward lands.
  events: { state: "joined" | "ordered" | "pending" | "earned" | "reversed"; date: string | null; release?: string | null; points: number }[]
}

// "off" is the store answering no account (referrals or rewards off); "error" is a read that failed.
export type FriendsRead = { status: "ok"; account: FriendAccount } | { status: "off" } | { status: "error" }

const cookie = "_rf_friend"
const endpoint = "/store/customers/me/friends"

export async function visitFriend(code = "") {
  const jar = await cookies()
  const ticket = jar.get(cookie)?.value
  if ((!code && !ticket) || typeof code !== "string" || code.length > 64) return null
  try {
    const result = await withShopperIp(() =>
      sdk.client.fetch<{ offer: Offer | null; ticket?: string }>("/store/friend-visit", {
        method: "POST", body: { ticket, code }, cache: "no-store",
      }))
    if (!result.offer || !result.ticket) {
      if (ticket) jar.delete(cookie)
      return null
    }
    if (code) jar.set(cookie, result.ticket, {
      httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax",
      path: "/", maxAge: result.offer.window * 86400,
    })
    return result.offer
  } catch {
    return null
  }
}

/**
 * `quick` is for checkout: one try with a short limit, never delaying or failing the order.
 * The shell keeps retrying the receipt afterwards.
 */
export async function bindFriend(options: { quick?: boolean } = {}) {
  const jar = await cookies()
  const ticket = jar.get(cookie)?.value
  if (!ticket) return true
  const headers = await getAuthHeaders()
  if (!headers.authorization) return false
  // The same receipt is safe to replay if the response was lost. Never extend
  // the backend's signup window or hold up sign-in on a long rate limit.
  for (let attempt = 0; attempt < (options.quick ? 1 : 2); attempt++) {
    try {
      await withShopperIp(() => sdk.client.fetch(endpoint, {
        method: "POST", headers, body: { ticket }, cache: "no-store", signal: AbortSignal.timeout(options.quick ? 700 : 1500),
      }))
      jar.delete(cookie)
      return true
    } catch (error) {
      const status = (error as { status?: number } | null)?.status
      if (status && status < 500 && status !== 408) break
      if (!attempt) await new Promise(resolve => setTimeout(resolve, 200))
    }
  }
  return false
}

export async function readFriends(): Promise<FriendsRead> {
  const headers = await getAuthHeaders()
  if (!headers.authorization) return { status: "off" }
  try {
    const result = await withShopperIp(() => sdk.client.fetch<{ account: FriendAccount | null }>(endpoint, {
      method: "GET", headers, cache: "no-store", signal: AbortSignal.timeout(3000),
    }))
    return result.account ? { status: "ok", account: result.account } : { status: "off" }
  } catch {
    return { status: "error" }
  }
}

export async function retrieveFriends() {
  const read = await readFriends()
  return read.status === "ok" ? read.account : null
}

// The answer is the same for every shopper, so one copy per server process is enough. A read that fails (a rate limit, an outage, the 3 second
// limit) keeps the last good on or off answer for one minute and no longer: turning the programme off still hides the link within a minute
// even when the store cannot be asked, and every good answer replaces it at once.
const KEEP_INVITES_ANSWER_MS = 60_000
let lastInvitesAnswer: { enabled: boolean; at: number } | null = null

export async function acceptsInvites() {
  try {
    const { enabled } = await withShopperIp(() => sdk.client.fetch<{ enabled: boolean }>("/store/friend-visit", {
      method: "GET", cache: "no-store", signal: AbortSignal.timeout(3000),
    }))
    lastInvitesAnswer = { enabled: enabled === true, at: Date.now() }
    return enabled === true
  } catch {
    const kept = lastInvitesAnswer
    return !!kept && kept.enabled && Date.now() - kept.at < KEEP_INVITES_ANSWER_MS
  }
}
