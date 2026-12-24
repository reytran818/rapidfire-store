import { normaliseEmail } from "./emails"

export const DAY_MS = 86_400_000

export type AttributionRow = {
  code_key: string
  first_seen_at: Date
  last_seen_at: Date
}

export type CodeState = {
  active: boolean
  affiliate_status: string
  program_enabled?: boolean
}

/** A code earns only while the program is on, the affiliate is active and the code itself is active. */
export function codeUsable(state: CodeState | null | undefined): boolean {
  return !!state && state.active && state.affiliate_status === "active" && state.program_enabled !== false
}

/** Is a click made at `clickedAt` still inside the window at `now`? A click from the future is refused. */
export function withinWindow(clickedAt: Date, now: Date, windowDays: number): boolean {
  const age = now.getTime() - clickedAt.getTime()
  if (!Number.isFinite(age) || age < -5 * 60_000) {
    return false
  }
  return age <= windowDays * DAY_MS
}

/** Clamp a client-supplied click time: never in the future. */
export function clampClick(clickedAt: Date, now: Date): Date {
  return clickedAt.getTime() > now.getTime() ? now : clickedAt
}

export type MergeResult =
  | { action: "ignore"; reason: "outside_window" }
  | { action: "insert"; row: AttributionRow }
  | { action: "update"; row: AttributionRow }
  | { action: "keep"; row: AttributionRow }

/**
 * Last click wins. `existing` is the row already stored for the cart; `incoming`
 * is the code seen now with the time the visitor clicked it. A click older than
 * the one already stored never replaces it (a stale tab cannot undo a newer
 * click); the same code keeps its first_seen_at.
 */
export function mergeAttribution(input: {
  existing: AttributionRow | null
  incomingKey: string
  clickedAt: Date
  now: Date
  windowDays: number
}): MergeResult {
  const { existing, incomingKey, now, windowDays } = input
  const clickedAt = clampClick(input.clickedAt, now)
  if (!withinWindow(clickedAt, now, windowDays)) {
    return { action: "ignore", reason: "outside_window" }
  }
  if (!existing) {
    return { action: "insert", row: { code_key: incomingKey, first_seen_at: clickedAt, last_seen_at: clickedAt } }
  }
  if (existing.code_key === incomingKey) {
    const last = clickedAt > existing.last_seen_at ? clickedAt : existing.last_seen_at
    const first = clickedAt < existing.first_seen_at ? clickedAt : existing.first_seen_at
    const changed = last.getTime() !== existing.last_seen_at.getTime() || first.getTime() !== existing.first_seen_at.getTime()
    const row = { code_key: incomingKey, first_seen_at: first, last_seen_at: last }
    return changed ? { action: "update", row } : { action: "keep", row }
  }
  if (clickedAt >= existing.last_seen_at) {
    return { action: "update", row: { code_key: incomingKey, first_seen_at: clickedAt, last_seen_at: clickedAt } }
  }
  return { action: "keep", row: existing }
}

/** The attribution still counts at order time: its last click is inside the window. */
export function attributionStillValid(row: Pick<AttributionRow, "last_seen_at">, now: Date, windowDays: number): boolean {
  return withinWindow(row.last_seen_at, now, windowDays)
}

export type SelfReferralInput = {
  orderCustomerId?: string | null
  orderEmail?: string | null
  affiliateCustomerId?: string | null
  affiliateEmail?: string | null
  affiliateCustomerEmail?: string | null
}

/** Buyer is the affiliate: same account, or the same normalised email as the contact or linked account. */
export function isSelfReferral(input: SelfReferralInput): boolean {
  if (input.orderCustomerId && input.affiliateCustomerId && input.orderCustomerId === input.affiliateCustomerId) {
    return true
  }
  const buyer = normaliseEmail(input.orderEmail)
  if (!buyer) {
    return false
  }
  return [input.affiliateEmail, input.affiliateCustomerEmail].some((e) => normaliseEmail(e) === buyer)
}
