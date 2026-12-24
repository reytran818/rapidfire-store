"use server"

import { sdk } from "@lib/config"
import { withShopperIp } from "@lib/util/shopper-ip"
import { getAuthHeaders } from "./cookies"
import { messageOf } from "@lib/util/action-result"

// Email preferences and the public lifecycle-email links (unsubscribe, confirm). The backend keeps preferences in its
// own table (never customer metadata) and takes the customer from the auth token. Order and account emails are
// transactional and cannot be turned off here.

export type EmailPreferences = {
  transactional: true
  marketing: "none" | "pending" | "confirmed"
  cart_reminders: boolean
  /** "Email me when it's back" notices for requests the shopper made. */
  stock_alerts: boolean
  /** "Running low?" reorder reminders (only with news and offers confirmed). */
  reorder_reminders: boolean
  /** The address used an unsubscribe link: nothing marketing-like is sent until it confirms again. */
  unsubscribed: boolean
}

export type SaveResult = { ok: true; preferences: EmailPreferences; message: string } | { ok: false; message: string }

export const retrieveEmailPreferences = async (): Promise<EmailPreferences | null> => {
  const auth = await getAuthHeaders()
  if (!("authorization" in auth)) {
    return null
  }
  try {
    const out = await sdk.client.fetch<{ preferences: EmailPreferences }>("/store/customers/me/email-preferences", {
      method: "GET",
      headers: auth,
      cache: "no-store",
    })
    return out.preferences
  } catch {
    return null
  }
}

async function post(body: { marketing?: boolean; cart_reminders?: boolean; stock_alerts?: boolean; reorder_reminders?: boolean }) {
  const auth = await getAuthHeaders()
  if (!("authorization" in auth)) {
    return null
  }
  return withShopperIp(() =>
    sdk.client.fetch<{
      preferences: EmailPreferences
      confirmation: "sent" | "pending" | "not_sent" | null
      notice: string | null
    }>("/store/customers/me/email-preferences", {
      method: "POST",
      headers: auth,
      body,
      cache: "no-store",
    })
  )
}

/** Form action for the account page. Returns messages instead of throwing (a production server action hides thrown messages). */
export async function saveEmailPreferences(_prev: SaveResult | null, formData: FormData): Promise<SaveResult> {
  const wantMarketing = formData.get("marketing") === "on"
  const wantReminders = formData.get("cart_reminders") === "on"
  const wantStockAlerts = formData.get("stock_alerts") === "on"
  const wantReorder = formData.get("reorder_reminders") === "on"
  const was = String(formData.get("was_marketing") ?? "none")
  try {
    const body: { marketing?: boolean; cart_reminders?: boolean; stock_alerts?: boolean; reorder_reminders?: boolean } = {
      cart_reminders: wantReminders,
      stock_alerts: wantStockAlerts,
      reorder_reminders: wantReorder,
    }
    if (wantMarketing && was === "none") {
      body.marketing = true
    } else if (!wantMarketing && was !== "none") {
      body.marketing = false
    }
    const out = await post(body)
    if (!out) {
      return { ok: false, message: "Please sign in again." }
    }
    if (out.notice) {
      return { ok: false, message: out.notice }
    }
    const message =
      out.confirmation === "sent"
        ? "Saved. We sent a confirmation email: marketing email starts once you confirm it."
        : out.confirmation === "pending"
          ? "Saved. A confirmation email was already sent; marketing email starts once you confirm it."
          : out.confirmation === "not_sent"
            ? "Saved, but we could not send the confirmation email right now. Marketing email starts once you confirm it, so please try again later."
            : "Saved."
    return { ok: true, preferences: out.preferences, message }
  } catch (error) {
    return { ok: false, message: messageOf(error, "We could not save your preferences. Please try again.") }
  }
}

/** Best effort, used right after registration when the box was ticked. */
export async function requestMarketingOptIn(): Promise<void> {
  try {
    await post({ marketing: true })
  } catch {
    // The account page offers it again.
  }
}

// ---- Public links (no login) ---------------------------------------------------------------------------------

export type UnsubscribeInfo = { valid: boolean; email?: string; unsubscribed?: boolean; unreachable?: boolean }

export async function lookupUnsubscribe(token: string): Promise<UnsubscribeInfo> {
  try {
    return await sdk.client.fetch<UnsubscribeInfo>("/store/email/unsubscribe", {
      method: "GET",
      query: { t: token },
      cache: "no-store",
    })
  } catch {
    // The store could not be reached: say so instead of calling a good link invalid.
    return { valid: false, unreachable: true }
  }
}

export async function submitUnsubscribe(token: string): Promise<{ ok: boolean; email?: string }> {
  try {
    return await withShopperIp(() =>
      sdk.client.fetch<{ ok: boolean; email?: string }>("/store/email/unsubscribe", {
        method: "POST",
        body: { token },
        cache: "no-store",
      })
    )
  } catch {
    return { ok: false }
  }
}

export async function submitConfirmSubscription(token: string): Promise<{ ok: boolean; reason?: string }> {
  try {
    const out = await withShopperIp(() =>
      sdk.client.fetch<{ ok: boolean; email?: string }>("/store/email/confirm", {
        method: "POST",
        body: { token },
        cache: "no-store",
      })
    )
    return { ok: Boolean(out.ok) }
  } catch (error) {
    // The backend answers { reason, message: reason } and the SDK client throws with that message.
    // message-ok: compared with known reasons, never shown
    const message = (error as { message?: string })?.message
    return { ok: false, reason: message === "superseded" || message === "expired" ? message : "invalid" }
  }
}
