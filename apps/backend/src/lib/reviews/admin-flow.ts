import type { ILockingModule, MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { withDataWriteLock } from "../data-requests/writer-guard"
import { screenReview, screenTestimonial, screenReviewText, type ReviewScreening } from "./compliance"
import { decideModeration, isRemovalOnly, validateReviewInput, type ModerationAction, type ReviewStatus } from "./moderation"

// Lock order: subject keys (held by the store middleware when a customer or cart is involved), then the global data
// boundary, then the review lock, matching erasure and guarded service writes.
export function withReviewLock<T>(scope: MedusaContainer, id: string, run: () => Promise<T>): Promise<T> {
  return withDataWriteLock(scope, () => scope.resolve<ILockingModule>(Modules.LOCKING).execute(`review:${id}`, run, { timeout: 15 }))
}

// What a staff edit/decision on a review does, as one pure function the route calls (and the tests exercise).
// The screening used for the decision is ALWAYS computed from the text as it will be saved.

export type ReviewRow = {
  id: string
  status: ReviewStatus
  rating: number
  title: string | null
  body: string
  original_title: string | null
  original_body: string | null
  staff_note: string | null
}

export type AdminChange = {
  action?: ModerationAction
  title?: string | null
  body?: string
  staff_note?: string | null
  acknowledge_flags?: boolean
}

export type AdminResult =
  | { ok: true; patch: Record<string, unknown>; screening: ReviewScreening }
  | { ok: false; code: string; message: string; screening: ReviewScreening }

export function applyAdminChange(row: ReviewRow, change: AdminChange, staffId: string | null, now = new Date()): AdminResult {
  let title = row.title
  let body = row.body
  const patch: Record<string, unknown> = {}

  const editsText = change.body !== undefined || change.title !== undefined
  if (editsText) {
    if (row.status === "approved") {
      return {
        ok: false,
        code: "invalid_state",
        message: "Unpublish the review before editing its text.",
        screening: screenReview({ title, body }),
      }
    }
    const checked = validateReviewInput({
      rating: row.rating,
      title: change.title === undefined ? row.title : change.title,
      body: change.body === undefined ? row.body : change.body,
    })
    if (!checked.ok) {
      return { ok: false, code: "invalid", message: checked.message, screening: screenReview({ title, body }) }
    }
    title = checked.value.title
    body = checked.value.body
    // Staff may only remove words the customer wrote, never add or change them (compared with the customer's original).
    const originalBody = row.original_body ?? row.body
    const originalTitle = row.original_body !== null ? row.original_title : row.title
    if (!isRemovalOnly(originalBody, body) || !isRemovalOnly(originalTitle, title)) {
      return {
        ok: false,
        code: "invalid",
        message: "Staff may only remove words from a review, not add or change any. Reject it instead, or delete the disallowed words.",
        screening: screenReview({ title: row.title, body: row.body }),
      }
    }
    if (title !== row.title || body !== row.body) {
      patch.title = title
      patch.body = body
      // Keep what the customer wrote the first time staff change it.
      if (row.original_body === null) patch.original_body = row.body
      if (row.original_title === null && row.title !== null) patch.original_title = row.title
    }
  }
  if (change.staff_note !== undefined) patch.staff_note = change.staff_note

  const screening = screenReview({ title, body })
  patch.screening = screening

  if (change.action) {
    const decision = decideModeration({
      action: change.action,
      current: row.status,
      screening,
      acknowledgeFlags: change.acknowledge_flags === true,
    })
    if (!decision.ok) return { ok: false, code: decision.code, message: decision.message, screening }
    patch.status = decision.status
    patch.moderated_by = staffId
    patch.moderated_at = now
  }
  return { ok: true, patch, screening }
}

export type TestimonialDraft = { quote: string; author_name: string; consent_confirmed: boolean; published: boolean }

/**
 * A testimonial may be published only with confirmed consent and text that passes the STRICT compliance screen
 * (testimonials are advertising: price, deal, free, giveaway and delivery claims block as well).
 */
export function checkTestimonialPublishable(t: TestimonialDraft): { ok: true } | { ok: false; message: string } {
  if (!t.published) return { ok: true }
  if (!t.consent_confirmed) {
    return { ok: false, message: "Confirm the customer agreed to this being shown before publishing." }
  }
  const screening = screenTestimonial({ quote: t.quote })
  if (screening.blocked) {
    return { ok: false, message: `The quote breaks a compliance rule: ${screening.violations.filter((v) => v.severity === "block").map((v) => `"${v.match}"`).join(", ")}. Edit it.` }
  }
  const name = screenReviewText(t.author_name)
  if (name.violations.some((v) => v.rule === "contact_info")) {
    return { ok: false, message: "The name must not contain contact details. Use a first name and last initial." }
  }
  if (t.author_name.trim().split(/\s+/).length > 2) {
    return { ok: false, message: "Use a first name and last initial only (for example Alex R.)." }
  }
  return { ok: true }
}
