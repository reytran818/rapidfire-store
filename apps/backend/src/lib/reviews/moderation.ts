import type { ReviewScreening } from "./compliance"

// Review lifecycle rules, pure so they can be unit tested. Nothing is public unless its status is "approved".

export type ReviewStatus = "pending" | "approved" | "rejected"

export const RATING_MIN = 1
export const RATING_MAX = 5
export const TITLE_MAX = 80
export const BODY_MIN = 10
export const BODY_MAX = 1500
/** Most reviews one customer may have waiting at once (stops queue flooding). */
export const MAX_PENDING_PER_CUSTOMER = 5
/** An approved review goes back to the queue at this many distinct reports. */
export const REPORTS_TO_UNPUBLISH = 3

export type ReviewInput = { rating: number; title: string | null; body: string }

export type InputResult = { ok: true; value: ReviewInput } | { ok: false; message: string }

const CONTROL = new RegExp("[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u200b-\\u200f\\u2028-\\u202e]", "g")
const collapse = (s: string) => s.replace(CONTROL, "").replace(/\s+/g, " ").trim()

export function validateReviewInput(raw: { rating?: unknown; title?: unknown; body?: unknown }): InputResult {
  const rating = typeof raw.rating === "string" && raw.rating.trim() !== "" ? Number(raw.rating) : raw.rating
  if (typeof rating !== "number" || !Number.isInteger(rating) || rating < RATING_MIN || rating > RATING_MAX) {
    return { ok: false, message: "Choose a rating from 1 to 5 stars." }
  }
  if (typeof raw.body !== "string") return { ok: false, message: "Write a few words about the product." }
  const body = collapse(raw.body)
  if (body.length < BODY_MIN) return { ok: false, message: `Write at least ${BODY_MIN} characters.` }
  if (body.length > BODY_MAX) return { ok: false, message: `Keep it under ${BODY_MAX} characters.` }
  let title: string | null = null
  if (raw.title !== undefined && raw.title !== null && raw.title !== "") {
    if (typeof raw.title !== "string") return { ok: false, message: "Title must be text." }
    title = collapse(raw.title)
    if (title.length > TITLE_MAX) return { ok: false, message: `Keep the title under ${TITLE_MAX} characters.` }
    if (!title) title = null
  }
  return { ok: true, value: { rating, title, body } }
}

export type ModerationAction = "approve" | "reject" | "unpublish"

export type ModerationDecision =
  | { ok: true; status: ReviewStatus }
  | { ok: false; code: "blocked" | "needs_acknowledgement" | "invalid_state"; message: string }

/**
 * `screening` must be the screening of the text AS IT IS NOW (re-run after any staff edit), never a stored result
 * from an older version of the text.
 */
export function decideModeration(input: {
  action: ModerationAction
  current: ReviewStatus
  screening: ReviewScreening
  acknowledgeFlags: boolean
}): ModerationDecision {
  const { action, current, screening } = input
  if (action === "reject") return { ok: true, status: "rejected" }
  if (action === "unpublish") {
    if (current !== "approved") return { ok: false, code: "invalid_state", message: "Only a published review can be unpublished." }
    return { ok: true, status: "pending" }
  }
  if (current === "approved") return { ok: false, code: "invalid_state", message: "This review is already published." }
  if (screening.blocked) {
    return {
      ok: false,
      code: "blocked",
      message: "This text breaks a compliance rule (health, effect, potency, youth appeal or contact details). Edit it or reject it.",
    }
  }
  if (screening.flagged && !input.acknowledgeFlags) {
    return { ok: false, code: "needs_acknowledgement", message: "This review has compliance flags. Read them and confirm to approve." }
  }
  return { ok: true, status: "approved" }
}

/**
 * Reports that count toward the automatic takedown: DISTINCT reporters whose key says verified (`v:`), made AFTER the
 * review was last decided by staff (`moderatedAt`; a re-approval clears the slate). Signed-out and unverified reports
 * are still counted for the staff queue (`reportsSince`) but never pull a review on their own.
 */
export type ReportRow = { reporter_key: string; created_at: Date | string }

const after = (r: ReportRow, since: Date | string | null | undefined) => !since || new Date(r.created_at).getTime() > new Date(since).getTime()

export function reportsSince(reports: ReportRow[], moderatedAt: Date | string | null | undefined): number {
  return new Set(reports.filter((r) => after(r, moderatedAt)).map((r) => r.reporter_key)).size
}

export function verifiedReportsSince(reports: ReportRow[], moderatedAt: Date | string | null | undefined): number {
  return new Set(reports.filter((r) => r.reporter_key.startsWith("v:") && after(r, moderatedAt)).map((r) => r.reporter_key)).size
}

/** What a reported review becomes: an approved one returns to the queue at the threshold of VERIFIED reports. */
export function statusAfterReport(current: ReviewStatus, verifiedReports: number): ReviewStatus {
  return current === "approved" && verifiedReports >= REPORTS_TO_UNPUBLISH ? "pending" : current
}

/** A review waiting in the queue counts toward the customer's limit only when it was never decided by staff. */
export const countsTowardPendingLimit = (r: { status: string; moderated_at?: Date | string | null }) => r.status === "pending" && !r.moderated_at

export type PublicReview = {
  id: string
  /** Staff removed words from what the customer wrote (shown as "Edited by Rapid Fire for our posting rules"). */
  edited: boolean
  rating: number
  title: string | null
  body: string
  display_name: string
  created_at: string
}

type Publishable = {
  id: string
  status: string
  rating: number
  title: string | null
  body: string
  display_name: string
  created_at: Date | string
  original_body?: string | null
}

/** The ONLY projection a shopper-facing route returns. Throws for anything that is not approved. */
export function toPublicReview(review: Publishable): PublicReview {
  if (review.status !== "approved") throw new Error("Only approved reviews are public")
  return {
    id: review.id,
    edited: review.original_body !== null && review.original_body !== undefined,
    rating: review.rating,
    title: review.title,
    body: review.body,
    display_name: review.display_name,
    created_at: new Date(review.created_at).toISOString(),
  }
}

const words = (text: string | null | undefined) => (text ?? "").toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []

/**
 * Default editing policy: staff may only REMOVE words the customer wrote (to take out something the rules forbid),
 * never add or change any. `edited` must be an in-order subsequence of `original`'s words (case and punctuation are
 * free). Owner decision F3 may relax this.
 */
export function isRemovalOnly(original: string | null | undefined, edited: string | null | undefined): boolean {
  const a = words(original)
  const b = words(edited)
  let i = 0
  for (const w of b) {
    while (i < a.length && a[i] !== w) i++
    if (i === a.length) return false
    i++
  }
  return true
}
