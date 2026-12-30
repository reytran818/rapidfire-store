// Cash App is a MANUAL rail: the customer sends money to the store's $cashtag
// and a staff member confirms it in the admin. Nothing here talks to Cash App.

import { storedRow } from "../../../lib/shop-settings/snapshot"

type Env = Record<string, string | undefined>

import type { HoursChange } from "./hours"
export { autoCancelHoursFor, hoursFor, reportedGraceHoursFor } from "./hours"
export type { HoursChange } from "./hours"

export type CashAppConfig = {
  /** Store cashtag without the leading "$" (undefined when unset or invalid: the provider refuses to start payments). */
  cashtag?: string
  /** Optional display name of the receiving Cash App account, shown so customers can check they found the right one. */
  recipientName?: string
  /** Hours after the order is placed before an unpaid Cash App order is cancelled automatically. */
  autoCancelHours: number
  /** Extra hours an order gets when the customer reported paying, so staff can match the payment first. */
  reportedGraceHours: number
  /**
   * Most open unpaid Cash App orders (placed, not captured, not canceled) one buyer may hold,
   * counted separately per email, per customer and per client IP. 0 disables the cap.
   */
  maxOpenUnpaid: number
  /** Set when staff changed the hours in Admin > Shop settings: orders placed before the change keep the longer time. */
  autoCancelChange?: HoursChange
  reportedGraceChange?: HoursChange
  /** Human-readable configuration problems (never contain secrets). */
  problems: string[]
}

export const DEFAULT_AUTO_CANCEL_HOURS = 48
export const DEFAULT_REPORTED_GRACE_HOURS = 24
export const MIN_AUTO_CANCEL_HOURS = 1
export const MAX_AUTO_CANCEL_HOURS = 24 * 30
/** Canceled Cash App payments created this recently are checked for an order that is still open. */
export const CANCELED_PAYMENT_LOOKBACK_MS = (MAX_AUTO_CANCEL_HOURS + 15 * 24) * 3_600_000
export const DEFAULT_MAX_OPEN_UNPAID = 2
export const MAX_MAX_OPEN_UNPAID = 100

// Cash App cashtags: 1-20 characters, letters, digits, "-" or "_", at least one letter.
const CASHTAG_RE = /^[A-Za-z0-9_-]{1,20}$/

/** Returns the cashtag without "$", or undefined when it is not a valid cashtag. */
export function normalizeCashtag(value: string | undefined): string | undefined {
  const trimmed = value?.trim().replace(/^\$/, "")
  if (!trimmed || !CASHTAG_RE.test(trimmed) || !/[A-Za-z]/.test(trimmed)) {
    return undefined
  }
  return trimmed
}

function hoursInRange(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
  problems: string[]
): number {
  const trimmed = raw?.trim()
  if (!trimmed) {
    return fallback
  }
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    problems.push(`${name} must be a number of hours between ${min} and ${max}; using ${fallback}`)
    return fallback
  }
  return parsed
}

function changeOf(key: string): HoursChange | undefined {
  const row = storedRow(key)
  return row && typeof row.previous === "number" ? { at: row.changed_at, previous: row.previous } : undefined
}

export function loadCashAppConfig(env: Env = process.env): CashAppConfig {
  const problems: string[] = []

  const rawCashtag = env.CASHAPP_CASHTAG?.trim()
  const cashtag = normalizeCashtag(rawCashtag)
  if (!rawCashtag) {
    problems.push("CASHAPP_CASHTAG is not set; Cash App payments are disabled")
  } else if (!cashtag) {
    problems.push("CASHAPP_CASHTAG is not a valid cashtag; Cash App payments are disabled")
  }

  const recipientName = env.CASHAPP_RECIPIENT_NAME?.trim().slice(0, 60) || undefined

  const autoCancelHours = hoursInRange(
    env.CASHAPP_AUTO_CANCEL_HOURS,
    DEFAULT_AUTO_CANCEL_HOURS,
    MIN_AUTO_CANCEL_HOURS,
    MAX_AUTO_CANCEL_HOURS,
    "CASHAPP_AUTO_CANCEL_HOURS",
    problems
  )
  const reportedGraceHours = hoursInRange(
    env.CASHAPP_REPORTED_GRACE_HOURS,
    DEFAULT_REPORTED_GRACE_HOURS,
    0,
    MAX_AUTO_CANCEL_HOURS,
    "CASHAPP_REPORTED_GRACE_HOURS",
    problems
  )

  // The 5% processing fee is no longer an env variable: it is the "Cash App processing fee" rule in Admin > Deals & fees
  // (a real credit line on the cart and order, off until the owner confirms). A leftover variable has no effect.
  const rawFee = env.CASHAPP_PROCESSING_FEE_PERCENT?.trim()
  if (rawFee && Number(rawFee) !== 0) {
    problems.push(
      "CASHAPP_PROCESSING_FEE_PERCENT is no longer used and has no effect; set the Cash App fee under Admin > Deals & fees"
    )
  }

  let maxOpenUnpaid = DEFAULT_MAX_OPEN_UNPAID
  const rawCap = env.CASHAPP_MAX_OPEN_UNPAID?.trim()
  if (rawCap) {
    const parsed = Number(rawCap)
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= MAX_MAX_OPEN_UNPAID) {
      maxOpenUnpaid = parsed
    } else {
      problems.push(
        `CASHAPP_MAX_OPEN_UNPAID must be a whole number from 0 (no cap) to ${MAX_MAX_OPEN_UNPAID}; using ${DEFAULT_MAX_OPEN_UNPAID}`
      )
    }
  }

  // Staff may change these three in Admin > Shop settings (never the cashtag). Only the real environment is overlaid.
  const own = env === process.env
  const chosen = (key: string) => (own ? storedRow(key)?.value : undefined)
  const hours = chosen("orders.cashapp_auto_cancel_hours")
  const grace = chosen("orders.cashapp_reported_grace_hours")
  const cap = chosen("orders.cashapp_max_open_unpaid")

  return {
    cashtag,
    recipientName,
    autoCancelHours: typeof hours === "number" ? hours : autoCancelHours,
    reportedGraceHours: typeof grace === "number" ? grace : reportedGraceHours,
    maxOpenUnpaid: typeof cap === "number" ? cap : maxOpenUnpaid,
    ...(own && typeof hours === "number" ? { autoCancelChange: changeOf("orders.cashapp_auto_cancel_hours") } : {}),
    ...(own && typeof grace === "number" ? { reportedGraceChange: changeOf("orders.cashapp_reported_grace_hours") } : {}),
    problems,
  }
}
