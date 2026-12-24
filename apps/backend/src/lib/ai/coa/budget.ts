import { worstCaseMs } from "../client"
import { COA_MAX_TOKENS } from "./extract"
import { priceFor, roundUsd } from "./pricing"

// Cost and abuse controls for the COA reader. Pure functions over the
// coa_extraction log rows, so the numbers survive restarts and are the same
// on every server process.
//
// - Monthly cap: AI_MONTHLY_BUDGET_USD (default 50), calendar month in UTC.
//   Spent = estimated cost of every read this month. A read in flight holds a
//   worst-case reservation until it finishes, so parallel uploads cannot
//   overshoot the cap by more than the requests already past the check.
// - Per-admin limits: RATE_LIMIT_PER_HOUR reads per rolling hour and
//   MAX_CONCURRENT reads in flight.

export const DEFAULT_MONTHLY_BUDGET_USD = 50
export const RATE_LIMIT_PER_HOUR = 30
export const MAX_CONCURRENT_PER_ADMIN = 2
// A "running" row older than this is treated as dead (crashed process): its
// reservation is released and it no longer counts as in flight. Derived from
// the per-call deadlines in src/lib/ai/client.ts (the longest run is a
// listing draft: extraction then writer, each with its retry) plus a margin
// for the photo work around them, so a reservation is never released while
// its call can still be running. Shared by the COA reader and the listing
// assistant (a bulk grouping run makes up to two scan calls in a row).
export const STALE_MARGIN_MS = 3 * 60 * 1000
export const STALE_RUNNING_MS =
  Math.max(worstCaseMs(["coa"]), worstCaseMs(["listing_extract", "listing_write"]), worstCaseMs(["listing_scan", "listing_scan"])) +
  STALE_MARGIN_MS

/** A running row past the stale window: its process died or it was cut off. */
export function isStaleRunning(row: { status: string; created_at: Date | string }, now: Date): boolean {
  return row.status === "running" && now.getTime() - time(row.created_at) >= STALE_RUNNING_MS
}

// Token guesses used only for the reservation (the real usage replaces it).
const SYSTEM_TOKENS = 2_500
const TOKENS_PER_PDF_PAGE = 4_000
const TOKENS_PER_IMAGE = 5_000

export type LogRow = {
  status: string
  cost_usd: number | null
  reserved_usd: number | null
  created_by: string | null
  created_at: Date | string
}

export function monthlyBudgetUsd(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.AI_MONTHLY_BUDGET_USD?.trim()
  if (!raw) {
    return DEFAULT_MONTHLY_BUDGET_USD
  }
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_MONTHLY_BUDGET_USD
}

export function monthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
}

function time(value: Date | string): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime()
}

function isLive(row: LogRow, now: Date): boolean {
  return row.status === "running" && now.getTime() - time(row.created_at) < STALE_RUNNING_MS
}

export type BudgetState = {
  limit_usd: number
  spent_usd: number
  reserved_usd: number
  remaining_usd: number
  month: string
}

export function budgetState(rows: LogRow[], now: Date, limit: number): BudgetState {
  const start = monthStart(now).getTime()
  let spent = 0
  let reserved = 0
  for (const row of rows) {
    if (time(row.created_at) < start) {
      continue
    }
    spent += row.cost_usd ?? 0
    if (isLive(row, now)) {
      reserved += row.reserved_usd ?? 0
    }
  }
  return {
    limit_usd: limit,
    spent_usd: roundUsd(spent),
    reserved_usd: roundUsd(reserved),
    remaining_usd: roundUsd(Math.max(0, limit - spent - reserved)),
    month: monthStart(now).toISOString().slice(0, 7),
  }
}

// Worst case for one read: the whole document uncached plus max_tokens of
// output, at the model's (or the most expensive known) price.
export function reservationUsd(model: string, kind: "pdf" | "image", pages: number): number {
  const { price } = priceFor(model)
  const input = SYSTEM_TOKENS + (kind === "pdf" ? Math.max(1, pages) * TOKENS_PER_PDF_PAGE : TOKENS_PER_IMAGE)
  return roundUsd((input * Math.max(price.input, price.cache_write) + COA_MAX_TOKENS * price.output) / 1_000_000)
}

export type LimitCheck =
  | { ok: true; budget: BudgetState }
  | { ok: false; code: "budget_exceeded" | "rate_limited" | "too_many_running"; message: string; budget: BudgetState }

export function checkLimits(input: {
  rows: LogRow[]
  actor_id: string | null
  now: Date
  limit_usd: number
  reservation_usd: number
}): LimitCheck {
  const budget = budgetState(input.rows, input.now, input.limit_usd)
  const mine = input.rows.filter((row) => row.created_by === input.actor_id)
  const running = mine.filter((row) => isLive(row, input.now)).length
  if (running >= MAX_CONCURRENT_PER_ADMIN) {
    return {
      ok: false,
      code: "too_many_running",
      message: `You already have ${running} certificates being read. Wait for one to finish.`,
      budget,
    }
  }
  const hourAgo = input.now.getTime() - 60 * 60 * 1000
  const lastHour = mine.filter((row) => time(row.created_at) >= hourAgo).length
  if (lastHour >= RATE_LIMIT_PER_HOUR) {
    return {
      ok: false,
      code: "rate_limited",
      message: `You have read ${lastHour} certificates in the last hour (limit ${RATE_LIMIT_PER_HOUR}). Try again later.`,
      budget,
    }
  }
  if (budget.spent_usd + budget.reserved_usd + input.reservation_usd > input.limit_usd) {
    return {
      ok: false,
      code: "budget_exceeded",
      message: `The monthly AI budget of $${input.limit_usd.toFixed(2)} is used up ($${budget.spent_usd.toFixed(2)} spent in ${budget.month}). Enter lab data by hand, or ask the owner to raise AI_MONTHLY_BUDGET_USD.`,
      budget,
    }
  }
  return { ok: true, budget }
}
