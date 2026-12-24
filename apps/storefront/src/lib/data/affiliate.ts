"use server"

import { sdk } from "@lib/config"
import { withShopperIp } from "@lib/util/shopper-ip"
import { cookies as nextCookies } from "next/headers"
import { revalidateTag } from "next/cache"
import { getAuthHeaders, getCacheTag, getCartId } from "./cookies"

// Affiliate referrals. The ?ref= code is validated by the backend, kept in a first-party cookie for the attribution
// window (last click wins) and recorded against the cart SERVER-SIDE (POST /store/affiliates/cart), never in cart
// metadata. A referral changes no price unless staff attached a Medusa promotion to the code.

const REF_COOKIE = "_rf_ref" // "<code>|<ISO time of the click>"
const DAY_COOKIE = "_rf_ref_d" // "<code lower-case>|<YYYY-MM-DD>": one counted click per visitor per day
const DEFAULT_WINDOW_DAYS = 30
const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,31}$/

type Landing = { valid: boolean; code?: string; window_days?: number }
type CartRecord = { recorded: boolean; code?: string; promotion_code?: string | null }

const baseCookie = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
}

/**
 * Called when a page loads with ?ref=CODE. Returns whether the code is valid; a valid one replaces any earlier code
 * (last click wins) and is remembered for the window. The click is counted at most once per visitor per day.
 */
export async function captureReferral(rawCode: string): Promise<{ valid: boolean }> {
  const code = (rawCode ?? "").trim()
  if (!CODE_RE.test(code)) {
    return { valid: false }
  }
  const cookies = await nextCookies()
  const today = new Date().toISOString().slice(0, 10)
  const alreadyCounted = cookies.get(DAY_COOKIE)?.value === `${code.toLowerCase()}|${today}`

  let landing: Landing
  try {
    landing = await withShopperIp(() =>
      sdk.client.fetch<Landing>("/store/affiliates/landing", {
        method: "POST",
        body: { code, count_click: !alreadyCounted },
        cache: "no-store",
      })
    )
  } catch {
    return { valid: false }
  }
  if (!landing.valid || !landing.code) {
    return { valid: false }
  }
  const maxAge = 60 * 60 * 24 * (landing.window_days ?? DEFAULT_WINDOW_DAYS)
  cookies.set(REF_COOKIE, `${landing.code}|${new Date().toISOString()}`, { ...baseCookie, maxAge })
  cookies.set(DAY_COOKIE, `${landing.code.toLowerCase()}|${today}`, { ...baseCookie, maxAge: 60 * 60 * 24 })
  return { valid: true }
}

async function readRefCookie(): Promise<{ code: string; clickedAt: string } | null> {
  const value = (await nextCookies()).get(REF_COOKIE)?.value
  if (!value) {
    return null
  }
  const [code, clickedAt] = value.split("|")
  return code && clickedAt && CODE_RE.test(code) ? { code, clickedAt } : null
}

/**
 * Tells the backend which referral code the current cart carries (the cookie's, or a code typed at checkout).
 * Safe to call again and again. When staff attached a Medusa promotion to the code, it is applied to the cart.
 */
export async function syncCartReferral(
  typedCode?: string,
  options: { recordOnly?: boolean; timeoutMs?: number } = {}
): Promise<{ recorded: boolean }> {
  const cartId = await getCartId()
  if (!cartId) {
    return { recorded: false }
  }
  const typed = typedCode?.trim()
  const cookie = await readRefCookie()
  const body = typed
    ? { cart_id: cartId, code: typed, source: "checkout" }
    : cookie
      ? { cart_id: cartId, code: cookie.code, clicked_at: cookie.clickedAt, source: "link" }
      : null
  if (!body || (typed && !CODE_RE.test(typed))) {
    return { recorded: false }
  }
  // recordOnly (placeOrder): only record the attribution. It never touches promotions (that would change the cart total
  // and refresh the payment collection right before completion) and it can never delay the order: a short deadline,
  // every error ignored.
  const controller = new AbortController()
  const timer = options.timeoutMs ? setTimeout(() => controller.abort(), options.timeoutMs) : null
  try {
    const call = withShopperIp(() =>
      sdk.client.fetch<CartRecord>("/store/affiliates/cart", {
        method: "POST",
        body,
        cache: "no-store",
        signal: controller.signal,
      })
    )
    const out = options.timeoutMs
      ? await Promise.race([
          call,
          new Promise<CartRecord>((resolve) => setTimeout(() => resolve({ recorded: false }), options.timeoutMs)),
        ])
      : await call
    if (!options.recordOnly && out.recorded && out.promotion_code) {
      try {
        const cart = await sdk.store.cart.retrieve(cartId, { fields: "+promotions.code" }, await getAuthHeaders())
        const applied = (cart.cart.promotions ?? []).map((p) => p.code).filter((c): c is string => !!c)
        if (!applied.includes(out.promotion_code)) {
          await sdk.store.cart.update(cartId, { promo_codes: [...applied, out.promotion_code] }, {}, await getAuthHeaders())
          revalidateTag(await getCacheTag("carts"))
        }
      } catch {
        // The promotion is optional; the referral itself is already recorded.
      }
    }
    return { recorded: !!out.recorded }
  } catch {
    return { recorded: false }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export type AffiliateDashboard = {
  affiliate: { name: string; status: string; rate_percent: number; hold_days: number; window_days: number }
  codes: Array<{ code: string; active: boolean; link: string; clicks: number }>
  clicks: number
  totals: { pending: number; approved: number; paid: number; clawback: number; balance: number; currency_code: string }
  referrals: Array<{
    id: string
    order_number: string
    ordered_at: string | null
    commission_amount: number
    status: string
    currency_code: string
    eligible_at: string | null
  }>
  payouts: Array<{ id: string; amount: number; currency_code: string; method: string; paid_on: string | null }>
}

/** The signed-in customer's affiliate dashboard, or null when they are not linked to an affiliate. */
export async function retrieveAffiliate(): Promise<AffiliateDashboard | null> {
  const authHeaders = await getAuthHeaders()
  if (!("authorization" in authHeaders)) {
    return null
  }
  try {
    const body = await sdk.client.fetch<Partial<AffiliateDashboard> & { affiliate: unknown }>("/store/customers/me/affiliate", {
      method: "GET",
      headers: authHeaders,
      cache: "no-store",
    })
    return body.affiliate ? (body as AffiliateDashboard) : null
  } catch {
    return null
  }
}

export type AffiliateConfig = { enabled: boolean; accept_applications: boolean; allow_checkout_code: boolean; window_days: number }

export async function getAffiliateConfig(): Promise<AffiliateConfig | null> {
  try {
    return await sdk.client.fetch<AffiliateConfig>("/store/affiliates/config", { method: "GET", cache: "no-store" })
  } catch {
    return null
  }
}

export type ApplyState = { ok: boolean; message: string }

/** The public "Become an affiliate" form. Creates a pending application for staff to approve. */
export async function applyToAffiliate(_prev: ApplyState | null, formData: FormData): Promise<ApplyState> {
  const field = (name: string) => String(formData.get(name) ?? "").trim()
  if (formData.get("accept_terms") !== "on") {
    return { ok: false, message: "Please accept the affiliate terms." }
  }
  try {
    await withShopperIp(() =>
      sdk.client.fetch("/store/affiliates/apply", {
        method: "POST",
        body: {
          name: field("name"),
          email: field("email"),
          ...(field("website") ? { website: field("website") } : {}),
          ...(field("message") ? { message: field("message") } : {}),
          accept_terms: true,
          company: field("company"),
        },
        cache: "no-store",
      })
    )
    return { ok: true, message: "Thanks. We review every application and will email you." }
  } catch (error) {
    // message-ok: only tested against known phrases, never shown
    const message = error instanceof Error ? error.message : ""
    if (/too many/i.test(message)) {
      return { ok: false, message: "Too many applications from this connection. Please try again later." }
    }
    if (/closed/i.test(message)) {
      return { ok: false, message: "Applications are closed right now." }
    }
    return { ok: false, message: "Please check your name and email and try again." }
  }
}

/** A code typed at checkout. */
export async function applyReferralCode(_prev: ApplyState | null, formData: FormData): Promise<ApplyState> {
  const code = String(formData.get("referral") ?? "").trim()
  if (!code) {
    return { ok: false, message: "" }
  }
  const out = await syncCartReferral(code)
  return out.recorded
    ? { ok: true, message: "Referral code added." }
    : { ok: false, message: "That referral code isn't valid." }
}
