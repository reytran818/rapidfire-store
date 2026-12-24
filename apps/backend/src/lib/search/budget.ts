// Dollar cap for the smart-search model calls (AI_SEARCH_MONTHLY_BUDGET_USD).
//
// Spend = tokens the API reported x the dated price table in src/lib/ai/coa/pricing.ts
// (imported, never copied). Once the calendar month's spend (UTC) reaches the cap the
// model is not asked any more and the rule parser answers, silently, until next month.
//
// Where the counter lives: one row per month in Postgres (`smart_search_budget`,
// micro-dollars, added to with an atomic `micro_usd = micro_usd + n`). Chosen over
// Redis because (1) every PM2 process shares it with no extra moving part, (2) it
// survives restarts and a Redis blip (the Redis-backed store silently falls back to
// per-process memory, which would under-count and let each process spend the cap
// again), and (3) model calls are rare (parsed queries are cached for 24 h and the
// per-minute limits cap the rest), so one tiny upsert per call costs nothing. Each
// process keeps the last total in memory and re-reads it at most every REFRESH_MS, so
// a request that does not call the model never touches the database for this.
// The estimate is ours, not an invoice: the Anthropic console is the source of truth.

import { costOf } from "../ai/coa/pricing"
import { type Db, queryRows } from "./db"
import { BUDGET_TABLE } from "./schema-sql"
import type { AiOutcome, AiUsage } from "./ai-parse"

export const DEFAULT_SEARCH_BUDGET_USD = 25
const MICRO = 1_000_000
const REFRESH_MS = 15_000

/** AI_SEARCH_MONTHLY_BUDGET_USD in dollars. Missing or invalid = 25; 0 turns the model off. */
export function searchBudgetUsd(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.AI_SEARCH_MONTHLY_BUDGET_USD?.trim()
  if (!raw) {
    return DEFAULT_SEARCH_BUDGET_USD
  }
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_SEARCH_BUDGET_USD
}

/** "2026-10": the calendar month in UTC. */
export function monthKey(now: Date | number = Date.now()): string {
  return new Date(now).toISOString().slice(0, 7)
}

/** Estimated dollars for one call's usage, from the shared price table. */
export function usageCostUsd(model: string, usage: AiUsage): number {
  return costOf({
    model,
    input_tokens: usage.input_tokens,
    output_tokens: usage.output_tokens,
    cache_creation_input_tokens: usage.cache_creation_input_tokens,
    cache_read_input_tokens: usage.cache_read_input_tokens,
  })
}

/** Where month totals are kept (micro-dollars). */
export interface BudgetLedger {
  read(month: string): Promise<number>
  /** Adds and returns the month's new total. */
  add(month: string, microUsd: number): Promise<number>
}

export class MemoryLedger implements BudgetLedger {
  private totals = new Map<string, number>()
  async read(month: string): Promise<number> {
    return this.totals.get(month) ?? 0
  }
  async add(month: string, microUsd: number): Promise<number> {
    const next = (this.totals.get(month) ?? 0) + microUsd
    this.totals.set(month, next)
    return next
  }
}

export class PgLedger implements BudgetLedger {
  constructor(private readonly db: Db) {}

  async read(month: string): Promise<number> {
    const rows = await queryRows(this.db, `select micro_usd from "${BUDGET_TABLE}" where month = ? and deleted_at is null`, [month])
    return Number(rows[0]?.micro_usd ?? 0)
  }

  async add(month: string, microUsd: number): Promise<number> {
    const rows = await queryRows(
      this.db,
      `insert into "${BUDGET_TABLE}" as b (month, micro_usd, calls) values (?, ?, 1)
       on conflict (month) do update set micro_usd = b.micro_usd + excluded.micro_usd, calls = b.calls + 1, updated_at = now()
       returning micro_usd`,
      [month, microUsd]
    )
    return Number(rows[0]?.micro_usd ?? microUsd)
  }
}

export type BudgetOptions = {
  cap_usd?: () => number
  now?: () => number
  refresh_ms?: number
}

export class SearchBudget {
  private month = ""
  private spentMicro = 0
  private syncedAt = 0
  private readonly capUsd: () => number
  private readonly now: () => number
  private readonly refreshMs: number

  constructor(
    private readonly ledger: BudgetLedger,
    options: BudgetOptions = {}
  ) {
    this.capUsd = options.cap_usd ?? (() => searchBudgetUsd())
    this.now = options.now ?? Date.now
    this.refreshMs = options.refresh_ms ?? REFRESH_MS
  }

  private async sync(): Promise<void> {
    const now = this.now()
    const month = monthKey(now)
    if (month === this.month && now - this.syncedAt < this.refreshMs) {
      return
    }
    if (month !== this.month) {
      this.month = month
      this.spentMicro = 0
    }
    this.syncedAt = now
    try {
      // never go below what this process already counted (a write that has not landed yet)
      this.spentMicro = Math.max(this.spentMicro, await this.ledger.read(month))
    } catch {
      // keep the last known total; the search itself must not fail over bookkeeping
    }
  }

  /** True while the month's spend is under the cap. A cap of 0 is always false. */
  async hasRoom(): Promise<boolean> {
    const cap = this.capUsd()
    if (cap <= 0) {
      return false
    }
    await this.sync()
    return this.spentMicro < Math.round(cap * MICRO)
  }

  /** Counts one call's cost. Returns the dollars added (0 when nothing is known to be billed). */
  async record(model: string, usage: AiUsage | null | undefined): Promise<number> {
    if (!usage) {
      return 0
    }
    const usd = usageCostUsd(model, usage)
    const micro = Math.round(usd * MICRO)
    if (micro <= 0) {
      return usd
    }
    await this.sync()
    this.spentMicro += micro
    try {
      this.spentMicro = Math.max(this.spentMicro, await this.ledger.add(this.month, micro))
      this.syncedAt = this.now()
    } catch {
      // stays counted in memory; the next successful read keeps the larger of the two
    }
    return usd
  }

  /** For logs and tests. */
  state(): { month: string; spent_usd: number; cap_usd: number } {
    return { month: this.month || monthKey(this.now()), spent_usd: this.spentMicro / MICRO, cap_usd: this.capUsd() }
  }
}

/** What to count for an outcome: the reported usage, or a timeout's estimate. Errors cost nothing. */
export function outcomeUsage(outcome: AiOutcome): AiUsage | null {
  return outcome.ok ? outcome.usage : (outcome.usage ?? null)
}

let shared: SearchBudget | null = null

/** One tracker per process, on the shared database. */
export function getSearchBudget(db: Db): SearchBudget {
  shared ??= new SearchBudget(new PgLedger(db))
  return shared
}

