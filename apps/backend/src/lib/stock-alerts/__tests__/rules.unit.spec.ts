import {
  DAY_MS,
  estimateReorderInterval,
  isReorderWindow,
  isStockAlertLive,
  REORDER_LEAD_DAYS,
  stockAlertExpiry,
  STOCK_ALERT_DAILY_LIMIT,
  STOCK_ALERT_TTL_DAYS,
} from "../rules"
import { decideEligibility } from "../../email/marketing-rules"
import { stockConfirmToken, verifyToken } from "../../email/tokens"

const NOW = Date.UTC(2026, 9, 17, 12, 0, 0)
const days = (n: number) => NOW + n * DAY_MS

describe("stock alert expiry and liveness", () => {
  it("requests expire 90 days after they are confirmed", () => {
    expect(STOCK_ALERT_TTL_DAYS).toBe(90)
    expect(stockAlertExpiry(NOW).getTime()).toBe(NOW + 90 * DAY_MS)
  })

  it("only an active, unexpired request is live", () => {
    const expires = new Date(days(10))
    expect(isStockAlertLive({ status: "active", expires_at: expires }, NOW)).toBe(true)
    expect(isStockAlertLive({ status: "active", expires_at: new Date(days(-1)) }, NOW)).toBe(false)
    expect(isStockAlertLive({ status: "pending", expires_at: expires }, NOW)).toBe(false)
    expect(isStockAlertLive({ status: "sent", expires_at: expires }, NOW)).toBe(false)
    expect(isStockAlertLive({ status: "cancelled", expires_at: null }, NOW)).toBe(false)
  })

  it("limits back-in-stock emails to three per address per day", () => {
    expect(STOCK_ALERT_DAILY_LIMIT).toBe(3)
  })
})

describe("reorder interval maths", () => {
  it("needs at least two purchases on different days", () => {
    expect(estimateReorderInterval([])).toBeNull()
    expect(estimateReorderInterval([days(0)])).toBeNull()
    // two orders placed on the same calendar day are one purchase
    expect(estimateReorderInterval([days(0), days(0) + 3_600_000])).toBeNull()
  })

  it("uses the gap between purchases and the last purchase as the base", () => {
    const out = estimateReorderInterval([days(-60), days(-30)])
    expect(out).not.toBeNull()
    expect(out!.intervalDays).toBe(30)
    // the due date is counted from the calendar day of the last purchase (UTC)
    const lastDay = Math.floor(days(-30) / DAY_MS) * DAY_MS
    expect(out!.dueAtMs).toBe(lastDay + 30 * DAY_MS)
  })

  it("takes the median of several gaps, so one long pause does not move the estimate", () => {
    // gaps are 28, 32 and 29 days: the median is 29
    const out = estimateReorderInterval([days(-90), days(-62), days(-30), days(-1)])
    expect(out!.intervalDays).toBe(29)
  })

  it("ignores customers who buy too often or too rarely to predict", () => {
    expect(estimateReorderInterval([days(-3), days(0)])).toBeNull()
    expect(estimateReorderInterval([days(-400), days(0)])).toBeNull()
  })

  it("reminds a few days before the estimated due date, not after it", () => {
    const due = days(10)
    expect(REORDER_LEAD_DAYS).toBe(3)
    expect(isReorderWindow(due, days(6.9))).toBe(false)
    expect(isReorderWindow(due, days(7))).toBe(true)
    expect(isReorderWindow(due, days(10))).toBe(true)
    expect(isReorderWindow(due, days(10.5))).toBe(false)
  })
})

describe("eligibility for the new kinds", () => {
  const email = "buyer@example.com"

  it("a requested back-in-stock notice needs no marketing consent, but not suppression or the alert switch off", () => {
    expect(decideEligibility({ kind: "requested_notice", email, suppressed: false, preference: null }).ok).toBe(true)
    expect(
      decideEligibility({
        kind: "requested_notice",
        email,
        suppressed: false,
        preference: { marketing: "none", cart_reminders: true, stock_alerts: false },
      })
    ).toEqual({ ok: false, reason: "alerts_off" })
    expect(decideEligibility({ kind: "requested_notice", email, suppressed: true, preference: null })).toEqual({
      ok: false,
      reason: "suppressed",
    })
  })

  it("a reorder reminder is marketing: confirmed consent, the switch on, and never when suppressed", () => {
    const confirmed = { marketing: "confirmed" as const, cart_reminders: true }
    expect(decideEligibility({ kind: "reorder_reminder", email, suppressed: false, preference: null })).toEqual({
      ok: false,
      reason: "no_marketing_consent",
    })
    expect(
      decideEligibility({
        kind: "reorder_reminder",
        email,
        suppressed: false,
        preference: { ...confirmed, reorder_reminders: false },
      })
    ).toEqual({ ok: false, reason: "reorder_off" })
    expect(
      decideEligibility({ kind: "reorder_reminder", email, suppressed: false, preference: { ...confirmed, reorder_reminders: true } })
    ).toEqual({ ok: true })
    expect(decideEligibility({ kind: "reorder_reminder", email, suppressed: true, preference: confirmed })).toEqual({
      ok: false,
      reason: "suppressed",
    })
  })
})

describe("stock confirmation token", () => {
  const SECRET = "unit-test-secret-0123456789"

  it("is accepted only for the stock purpose and expires", () => {
    const token = stockConfirmToken("stka_1", NOW, SECRET, NOW)
    expect(verifyToken(token, "stock", SECRET, NOW)).toMatchObject({ ok: true, payload: { i: "stka_1" } })
    expect(verifyToken(token, "confirm", SECRET, NOW)).toEqual({ ok: false, reason: "wrong_purpose" })
    expect(verifyToken(token, "stock", SECRET, NOW + 8 * DAY_MS)).toEqual({ ok: false, reason: "expired" })
  })
})
