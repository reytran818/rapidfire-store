// Recovery statistics for the "Abandoned carts" admin page. The totals are computed by one SQL aggregate over EVERY
// abandoned_cart row (not a capped read of the newest rows), so they stay right however many carts have been reminded.
import { type KnexLike, rowsOf } from "../inventory/ledger-store"

export type AbandonedSummary = {
  /** Carts that were sent at least one reminder. */
  reminded: number
  emails_sent: number
  /** Reminded carts whose order was PAID and not canceled. */
  recovered: number
  /** recovered / reminded, 0 when none were reminded. Rounded to a tenth of a percent. */
  recovery_rate_percent: number
  /** Sum of the item subtotals of the recovered orders, cents. */
  recovered_value_cents: number
  stopped: number
  active: number
}

// No bare question mark in this file's SQL (knex rewrites it to a binding).
export const ABANDONED_STATS_SQL = `
select count(*) filter (where reminders_sent > 0) as reminded,
       coalesce(sum(reminders_sent) filter (where reminders_sent > 0), 0) as emails_sent,
       count(*) filter (where reminders_sent > 0 and status = 'recovered') as recovered,
       coalesce(sum(recovered_value_cents) filter (where reminders_sent > 0 and status = 'recovered'), 0) as recovered_value_cents,
       count(*) filter (where reminders_sent > 0 and status = 'stopped') as stopped,
       count(*) filter (where reminders_sent > 0 and status = 'active') as active
  from abandoned_cart
 where deleted_at is null`

type AggregateRow = Record<string, string | number | null | undefined>

const n = (value: unknown) => {
  const parsed = Number(value ?? 0)
  return Number.isFinite(parsed) ? parsed : 0
}

/** Postgres returns bigint aggregates as strings. */
export function summaryFromAggregate(row: AggregateRow | undefined): AbandonedSummary {
  const reminded = n(row?.reminded)
  const recovered = n(row?.recovered)
  return {
    reminded,
    emails_sent: n(row?.emails_sent),
    recovered,
    recovery_rate_percent: reminded ? Math.round((recovered / reminded) * 1000) / 10 : 0,
    recovered_value_cents: n(row?.recovered_value_cents),
    stopped: n(row?.stopped),
    active: n(row?.active),
  }
}

export async function loadAbandonedSummary(db: Pick<KnexLike, "raw">): Promise<AbandonedSummary> {
  const [row] = rowsOf(await db.raw(ABANDONED_STATS_SQL))
  return summaryFromAggregate(row)
}
