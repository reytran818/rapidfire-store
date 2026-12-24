import { budgetState, STALE_RUNNING_MS, type BudgetState, type LogRow } from "../coa/budget"
import { priceFor, roundUsd } from "../coa/pricing"
import { EXTRACT_MAX_TOKENS, SCAN_MAX_TOKENS, WRITE_MAX_TOKENS } from "./extract"

// Cost and abuse controls for the listing assistant, computed from its own
// log rows (listing_generation) with the COA reader's helpers.
//
// Its own monthly cap, AI_LISTING_MONTHLY_BUDGET_USD (default 50, calendar
// month UTC, 0 = off), rather than sharing AI_MONTHLY_BUDGET_USD: a bulk
// listing session (dozens of products) must never use up the money the COA
// reader needs for lab data, and the COA reader's accounting (DECISIONS.md:
// "the budget covers the COA reader only") stays as decided. Each feature's
// spend is visible on its own.
//
// Per admin: LISTING_RATE_PER_HOUR calls per rolling hour (a bulk session of
// 40 products fits) and MAX_CONCURRENT calls in flight.

export const DEFAULT_LISTING_BUDGET_USD = 50
export const LISTING_RATE_PER_HOUR = 60
export const LISTING_MAX_CONCURRENT = 3

// Token guesses used only for the reservation (real usage replaces it).
const SYSTEM_TOKENS = 3_000
// A 1568 px photo is about 1568 x 1176 / 750 = ~2,500 tokens; never more
// than ~4,800 on the high-resolution models (the API's own cap per image).
export const TOKENS_PER_API_IMAGE = 2_500
export const TOKENS_PER_SCAN_IMAGE = 800
const WRITER_INPUT_TOKENS = 4_000

export function listingBudgetUsd(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.AI_LISTING_MONTHLY_BUDGET_USD?.trim()
  if (!raw) {
    return DEFAULT_LISTING_BUDGET_USD
  }
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_LISTING_BUDGET_USD
}

/** Worst case for one call: every token uncached plus max_tokens of output. */
export function listingReservationUsd(model: string, kind: "draft" | "group", photos: number): number {
  const { price } = priceFor(model)
  const inputRate = Math.max(price.input, price.cache_write)
  if (kind === "group") {
    const input = SYSTEM_TOKENS + photos * TOKENS_PER_SCAN_IMAGE
    return roundUsd((input * inputRate + SCAN_MAX_TOKENS * price.output) / 1_000_000)
  }
  const input = SYSTEM_TOKENS + photos * TOKENS_PER_API_IMAGE + SYSTEM_TOKENS + WRITER_INPUT_TOKENS
  return roundUsd((input * inputRate + (EXTRACT_MAX_TOKENS + WRITE_MAX_TOKENS) * price.output) / 1_000_000)
}

/** Worst case of the writer call alone (part of a draft's reservation). */
export function writerReservationUsd(model: string): number {
  const { price } = priceFor(model)
  const inputRate = Math.max(price.input, price.cache_write)
  return roundUsd(((SYSTEM_TOKENS + WRITER_INPUT_TOKENS) * inputRate + WRITE_MAX_TOKENS * price.output) / 1_000_000)
}

function time(value: Date | string): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime()
}

export type ListingLimitCheck =
  | { ok: true; budget: BudgetState }
  | { ok: false; code: "budget_exceeded" | "rate_limited" | "too_many_running" | "ai_budget_off"; message: string; budget: BudgetState }

export function checkListingLimits(input: {
  rows: LogRow[]
  actor_id: string | null
  now: Date
  limit_usd: number
  reservation_usd: number
  per_hour?: number
  concurrent?: number
}): ListingLimitCheck {
  const budget = budgetState(input.rows, input.now, input.limit_usd)
  const perHour = input.per_hour ?? LISTING_RATE_PER_HOUR
  const concurrent = input.concurrent ?? LISTING_MAX_CONCURRENT
  if (input.limit_usd <= 0) {
    return {
      ok: false,
      code: "ai_budget_off",
      message: "The listing assistant's monthly budget is 0 (AI_LISTING_MONTHLY_BUDGET_USD), so it is switched off.",
      budget,
    }
  }
  const mine = input.rows.filter((row) => row.created_by === input.actor_id)
  const running = mine.filter(
    (row) => row.status === "running" && input.now.getTime() - time(row.created_at) < STALE_RUNNING_MS
  ).length
  if (running >= concurrent) {
    return {
      ok: false,
      code: "too_many_running",
      message: `You already have ${running} listings being generated. Wait for one to finish.`,
      budget,
    }
  }
  const hourAgo = input.now.getTime() - 60 * 60 * 1000
  const lastHour = mine.filter((row) => time(row.created_at) >= hourAgo).length
  if (lastHour >= perHour) {
    return {
      ok: false,
      code: "rate_limited",
      message: `You have run the listing assistant ${lastHour} times in the last hour (limit ${perHour}). Try again later.`,
      budget,
    }
  }
  if (budget.spent_usd + budget.reserved_usd + input.reservation_usd > input.limit_usd) {
    return {
      ok: false,
      code: "budget_exceeded",
      message: `The listing assistant's monthly budget of $${input.limit_usd.toFixed(2)} is used up ($${budget.spent_usd.toFixed(2)} spent in ${budget.month}). Write the listing by hand, or ask the owner to raise AI_LISTING_MONTHLY_BUDGET_USD.`,
      budget,
    }
  }
  return { ok: true, budget }
}

export { budgetState, type LogRow }
