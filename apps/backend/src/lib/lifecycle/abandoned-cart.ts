import { normaliseEmail } from "../email/marketing-rules"

// Which carts get an abandoned-checkout reminder, and when. Pure (unit tested); the job in
// abandoned-runner.ts loads the data and sends.
//
// Rules (docs: CLAUDE.md "Email and notifications"):
//  - the cart has a valid email, at least one item, a valid signed 21+ record (hasValidAgeVerification), and is
//    not completed; the sender additionally requires confirmed marketing consent by default;
//  - first reminder once the cart has been idle for the first delay (default 24 h), second after the second
//    delay (default 72 h) and at least 12 h after the first; never more than 2 per cart;
//  - none when the cart was completed, the customer ordered since the cart was made, the address is
//    suppressed or has reminders off (checked by the sender), an item is unavailable, or a crypto payment
//    holds the cart (an open crypto transaction may be about to pay it);
//  - never for carts last touched before the feature was switched on (no backlog mail), and never late: a
//    reminder more than 48 h past its due time is skipped.

export const MAX_REMINDERS = 2
export const MAX_SEND_FAILURES = 3
export const SECOND_REMINDER_MIN_GAP_HOURS = 12
export const LATE_WINDOW_HOURS = 48
const HOUR_MS = 3_600_000

export type CartItemRecord = {
  variant_id?: string | null
  title?: string | null
  product_title?: string | null
  variant_title?: string | null
  quantity?: unknown
  unit_price?: unknown
}

export type CartCandidate = {
  id: string
  email?: string | null
  customer_id?: string | null
  currency_code?: string | null
  created_at: Date | string
  updated_at: Date | string
  completed_at?: Date | string | null
  items: CartItemRecord[]
  /** True when a crypto payment session holds the cart (cartIsLocked). */
  locked: boolean
  /** True when the cart carries a genuine, signed 21+ record for THIS cart that still holds today. */
  ageVerified: boolean
}

export type CartState = {
  status?: "active" | "recovered" | "stopped" | null
  reminders_sent?: number | null
  send_failures?: number | null
  last_reminder_at?: Date | string | null
} | null

export type ReminderSettings = {
  enabled: boolean
  enabledAt: Date | string | null
  firstDelayHours: number
  secondDelayHours: number
}

export type ReminderDecision =
  | { action: "send"; step: 1 | 2 }
  | { action: "wait"; reason: "not_due" }
  | {
      action: "skip"
      reason:
        | "disabled"
        | "no_email"
        | "empty"
        | "no_age_record"
        | "before_enabled"
        | "crypto_locked"
        | "unavailable"
        | "too_late"
    }
  | { action: "stop"; reason: "completed" | "ordered" | "max_reminders" | "send_failed" | "closed" }

const ms = (value: Date | string | null | undefined): number | null => {
  if (!value) {
    return null
  }
  const t = new Date(value).getTime()
  return Number.isFinite(t) ? t : null
}

export function decideReminder(input: {
  cart: CartCandidate
  state: CartState
  settings: ReminderSettings
  now: number
  /** Time of the newest order placed with this cart's email, if any. */
  latestOrderAt: Date | string | null
  /** True when any line's variant is out of stock or its product is not published. */
  unavailable: boolean
}): ReminderDecision {
  const { cart, state, settings, now } = input
  if (!settings.enabled) {
    return { action: "skip", reason: "disabled" }
  }
  if (cart.completed_at) {
    return { action: "stop", reason: "completed" }
  }
  if (state?.status === "recovered" || state?.status === "stopped") {
    return { action: "stop", reason: "closed" }
  }
  if (!normaliseEmail(cart.email ?? "")) {
    return { action: "skip", reason: "no_email" }
  }
  if (!cart.items.length || !cart.items.some((i) => Number(i.quantity) > 0)) {
    return { action: "skip", reason: "empty" }
  }
  if (!cart.ageVerified) {
    return { action: "skip", reason: "no_age_record" }
  }
  const updated = ms(cart.updated_at)
  const created = ms(cart.created_at)
  if (updated === null || created === null) {
    return { action: "skip", reason: "empty" }
  }
  const enabledAt = ms(settings.enabledAt)
  if (enabledAt !== null && updated < enabledAt) {
    return { action: "skip", reason: "before_enabled" }
  }
  const lastOrder = ms(input.latestOrderAt)
  if (lastOrder !== null && lastOrder >= created) {
    return { action: "stop", reason: "ordered" }
  }
  const sent = state?.reminders_sent ?? 0
  if (sent >= MAX_REMINDERS) {
    return { action: "stop", reason: "max_reminders" }
  }
  if ((state?.send_failures ?? 0) >= MAX_SEND_FAILURES) {
    return { action: "stop", reason: "send_failed" }
  }
  if (cart.locked) {
    return { action: "skip", reason: "crypto_locked" }
  }

  const step: 1 | 2 = sent === 0 ? 1 : 2
  const delayHours = step === 1 ? settings.firstDelayHours : settings.secondDelayHours
  const idleHours = (now - updated) / HOUR_MS
  if (idleHours < delayHours) {
    return { action: "wait", reason: "not_due" }
  }
  if (idleHours > delayHours + LATE_WINDOW_HOURS) {
    return { action: "skip", reason: "too_late" }
  }
  if (step === 2) {
    const last = ms(state?.last_reminder_at)
    if (last !== null && now - last < SECOND_REMINDER_MIN_GAP_HOURS * HOUR_MS) {
      return { action: "wait", reason: "not_due" }
    }
  }
  if (input.unavailable) {
    return { action: "skip", reason: "unavailable" }
  }
  return { action: "send", step }
}

export type VariantStock = {
  manage_inventory?: boolean | null
  allow_backorder?: boolean | null
  /** Sum of stocked minus reserved over the stock locations, for managed variants. */
  available?: number | null
  published?: boolean | null
}

/** True when a line cannot be bought now: unknown or unpublished product, or managed stock below the quantity. */
export function anyItemUnavailable(items: CartItemRecord[], stock: Map<string, VariantStock>): boolean {
  return items.some((item) => {
    const quantity = Number(item.quantity) || 0
    if (quantity <= 0) {
      return false
    }
    const v = item.variant_id ? stock.get(item.variant_id) : undefined
    if (!v || v.published === false) {
      return true
    }
    if (v.manage_inventory && !v.allow_backorder) {
      return (v.available ?? 0) < quantity
    }
    return false
  })
}

/**
 * Why a cart is not (or no longer) being reminded, as stored in abandoned_cart.stop_reason and shown in the admin
 * list. TERMINAL reasons close the row (status "stopped"); the others only explain the current state of a cart that
 * was already reminded and are cleared when the situation changes.
 */
/** An order placed after a reminder is waited for this long to be paid; recovered rows are re-checked at any age. */
export const RECOVERY_WINDOW_DAYS = 30

export type RecoveryOrder = { status?: string | null; created_at?: string | Date | null; paid: boolean }
export type RecoveryDecision = "recovered" | "canceled" | "expired" | "waiting"

/**
 * Recovered = the order is PAID (a completed payment collection) and not canceled. A canceled order is never a recovery
 * (even if it was paid first). An order still unpaid RECOVERY_WINDOW_DAYS after it was placed is given up on. Otherwise we
 * wait: a Cash App order is only paid when staff mark it paid.
 */
export function decideRecovery(order: RecoveryOrder, now: number): RecoveryDecision {
  if (order.status === "canceled") {
    return "canceled"
  }
  if (order.paid) {
    return "recovered"
  }
  const placed = order.created_at ? new Date(order.created_at).getTime() : NaN
  if (Number.isFinite(placed) && now - placed > RECOVERY_WINDOW_DAYS * 24 * 3_600_000) {
    return "expired"
  }
  return "waiting"
}

export const TERMINAL_STOP_REASONS = new Set(["completed", "ordered", "max_reminders", "send_failed"])
/** Closed by the recovery check: never looked at again. */
export const CLOSED_RECOVERY_REASONS = new Set(["order_canceled", "order_unpaid"])
