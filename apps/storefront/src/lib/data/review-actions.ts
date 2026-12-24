"use server"

import { sdk } from "@lib/config"
import { withShopperIp } from "@lib/util/shopper-ip"
import { getAuthHeaders } from "./cookies"
import { messageOf } from "@lib/util/action-result"

// Customer-side review actions. The signed-in customer comes from the httpOnly auth cookie, forwarded as a bearer
// token by the Next server; the browser never sees it. Eligibility is decided by the backend from the customer's
// own paid orders, not by anything sent from here. Every action returns { ok, message } (a thrown error would be
// redacted in production builds).

export type ReviewEligibility = {
  signedIn: boolean
  eligible: boolean
  reason: "ok" | "no_paid_order" | "already_reviewed" | "signed_out" | "error"
  existingStatus: "pending" | "approved" | "rejected" | null
  /** The name the customer would be shown as ("Alex R."), from their own account. */
  displayName?: string | null
}

export async function getReviewEligibility(productId: string): Promise<ReviewEligibility> {
  const headers = await getAuthHeaders()
  if (!("authorization" in headers)) {
    return { signedIn: false, eligible: false, reason: "signed_out", existingStatus: null }
  }
  try {
    const out = await sdk.client.fetch<{ eligible: boolean; reason: ReviewEligibility["reason"]; existing_status: ReviewEligibility["existingStatus"]; display_name?: string | null }>(
      "/store/reviews/eligibility",
      { method: "GET", query: { product_id: productId }, headers, cache: "no-store" }
    )
    return { signedIn: true, eligible: out.eligible, reason: out.reason, existingStatus: out.existing_status, displayName: out.display_name ?? null }
  } catch (error) {
    const status = (error as { status?: number })?.status
    return { signedIn: status !== 401, eligible: false, reason: status === 401 ? "signed_out" : "error", existingStatus: null }
  }
}

export type ReviewFormState = { ok: boolean; message: string } | null

export async function submitReview(_prev: ReviewFormState, formData: FormData): Promise<ReviewFormState> {
  const headers = await getAuthHeaders()
  if (!("authorization" in headers)) return { ok: false, message: "Sign in to write a review." }
  const productId = String(formData.get("product_id") ?? "")
  const rating = Number(formData.get("rating"))
  const title = String(formData.get("title") ?? "").trim()
  const body = String(formData.get("body") ?? "")
  const anonymous = formData.get("anonymous") === "on"
  // Honeypot: people never fill this.
  if (String(formData.get("company") ?? "")) return { ok: true, message: "Thank you." }
  if (!productId) return { ok: false, message: "Something went wrong. Please reload the page." }
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return { ok: false, message: "Choose a rating from 1 to 5 stars." }
  try {
    await withShopperIp(() =>
      sdk.client.fetch<{ message?: string }>("/store/reviews", {
        method: "POST",
        headers,
        body: { product_id: productId, rating, title: title || null, body, anonymous },
        cache: "no-store",
      })
    )
    return { ok: true, message: "Thank you. Your review will appear after our team has read it." }
  } catch (error) {
    return {
      ok: false,
      message:
        (error as { status?: number })?.status === 429
          ? "You are posting too quickly. Please try again later."
          : messageOf(error, "We could not save your review. Please try again."),
    }
  }
}

export async function reportReview(reviewId: string, reason: string): Promise<{ ok: boolean; message: string }> {
  try {
    const headers = await getAuthHeaders()
    await withShopperIp(() =>
      sdk.client.fetch("/store/reviews/" + encodeURIComponent(reviewId) + "/report", {
        method: "POST",
        headers,
        body: { reason },
        cache: "no-store",
      })
    )
    return { ok: true, message: "Thank you. We will take a look." }
  } catch {
    return { ok: false, message: "We could not send your report. Please try again." }
  }
}
