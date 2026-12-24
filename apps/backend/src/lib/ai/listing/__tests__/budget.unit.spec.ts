import {
  checkListingLimits,
  DEFAULT_LISTING_BUDGET_USD,
  LISTING_MAX_CONCURRENT,
  LISTING_RATE_PER_HOUR,
  listingBudgetUsd,
  listingReservationUsd,
  type LogRow,
} from "../budget"
import { STALE_RUNNING_MS } from "../../coa/budget"
import { NOW } from "./fixtures"

const row = (over: Partial<LogRow> = {}): LogRow => ({
  status: "succeeded",
  cost_usd: 0.15,
  reserved_usd: 0,
  created_by: "user_a",
  created_at: new Date(NOW.getTime() - 2 * 60 * 60 * 1000),
  ...over,
})

const check = (rows: LogRow[], limit = 50, reservation = 0.5, actor = "user_a") =>
  checkListingLimits({ rows, actor_id: actor, now: NOW, limit_usd: limit, reservation_usd: reservation })

describe("listing budget", () => {
  it("has its own monthly cap, AI_LISTING_MONTHLY_BUDGET_USD (default $50)", () => {
    expect(listingBudgetUsd({})).toBe(DEFAULT_LISTING_BUDGET_USD)
    expect(listingBudgetUsd({ AI_LISTING_MONTHLY_BUDGET_USD: "20" })).toBe(20)
    expect(listingBudgetUsd({ AI_LISTING_MONTHLY_BUDGET_USD: "x" })).toBe(50)
    // The COA reader's variable does not change it.
    expect(listingBudgetUsd({ AI_MONTHLY_BUDGET_USD: "5" })).toBe(50)
  })

  it("reserves the worst case: every photo uncached plus both calls' max output", () => {
    const one = listingReservationUsd("claude-opus-5-5", "draft", 1)
    const eight = listingReservationUsd("claude-opus-5-5", "draft", 8)
    expect(eight).toBeGreaterThan(one)
    expect(eight).toBeLessThan(1)
    // Unknown models are priced at the most expensive known rates.
    expect(listingReservationUsd("mystery-model", "draft", 8)).toBeGreaterThan(eight)
  })

  it("allows a call within budget", () => {
    expect(check([row()]).ok).toBe(true)
  })

  it("refuses when spent + in-flight reservations + this call exceed the cap", () => {
    const result = check([row({ cost_usd: 49.7 })])
    expect(result).toMatchObject({ ok: false, code: "budget_exceeded" })
    // Last month's spend does not count.
    expect(check([row({ cost_usd: 49.7, created_at: new Date("2026-09-20T00:00:00Z") })]).ok).toBe(true)
    // Another admin's running call holds its reservation.
    expect(check([row({ cost_usd: 49, status: "succeeded" }), row({ status: "running", reserved_usd: 0.6, created_by: "user_b", created_at: NOW })]).ok).toBe(false)
  })

  it("a cap of 0 switches the assistant off", () => {
    expect(check([], 0)).toMatchObject({ ok: false, code: "ai_budget_off" })
  })

  it("rate-limits each admin per hour, without affecting others", () => {
    const recent = Array.from({ length: LISTING_RATE_PER_HOUR }, () => row({ created_at: new Date(NOW.getTime() - 10 * 60 * 1000), cost_usd: 0 }))
    expect(check(recent)).toMatchObject({ ok: false, code: "rate_limited" })
    expect(check(recent, 50, 0.5, "user_b").ok).toBe(true)
  })

  it("limits calls in flight per admin; a crashed call stops counting after the stale window", () => {
    const running = Array.from({ length: LISTING_MAX_CONCURRENT }, () => row({ status: "running", created_at: new Date(NOW.getTime() - 60 * 1000), cost_usd: 0 }))
    expect(check(running)).toMatchObject({ ok: false, code: "too_many_running" })
    // Still in flight just inside the window (a call can legitimately run that long).
    const late = running.map((r) => ({ ...r, created_at: new Date(NOW.getTime() - STALE_RUNNING_MS + 60 * 1000) }))
    expect(check(late)).toMatchObject({ ok: false, code: "too_many_running" })
    const stale = running.map((r) => ({ ...r, created_at: new Date(NOW.getTime() - STALE_RUNNING_MS - 1) }))
    expect(check(stale).ok).toBe(true)
  })
})
