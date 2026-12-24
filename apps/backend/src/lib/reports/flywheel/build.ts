import type { KnexLike } from "../../inventory/ledger-store"
import { addDays, laDay } from "../../visitor-tracking/days"
import { isTrackingEnabled, retentionDays } from "../../visitor-tracking/config"
import type { OrderFact } from "../types"
import {
  conversionMetric, dispatchMetric, lostSearchMetric, onTimeMetric, outOfStockMetric, replyMetric, salesMetrics,
  type Metric, unsubscribeMetric,
} from "./metrics"
import * as load from "./load"
import { buildWeeks, rangeOf, type Week } from "./weeks"

export type Flywheel = {
  as_of: string
  /** Plain note about the part of the page that may lag. */
  lag_note: string
  /** Plain note about closed weeks whose figures can change after the fact. */
  restated_note: string
  timezone: "America/Los_Angeles"
  weeks: Array<Pick<Week, "key" | "from" | "to" | "current">>
  metrics: Metric[]
}

export const LAG_NOTE =
  "Revenue, order, repeat, on-time and dispatch rows use the same order data as the Sales report, which can be up to a minute behind. Everything else is read live."

/**
 * Every source below is read as it stands today, so a closed week can change: the rows it counts are edited or removed later.
 * Keep this list in step with the sources in load.ts.
 */
export const RESTATED_NOTE =
  "Closed weeks can still change. Orders that are canceled, refunded or returned later are restated in their week, and so are the sales figures they feed. An unsubscribe or complaint leaves the list when the person confirms marketing again, or when staff clear it, so that week's count falls. A customer erased under a data request also loses their sent-email rows, list entries, order notes, tracking rows (their visitors and purchase events) and staff flags, and their orders lose the link to the buyer and their imported-payment record. Without that record, imported paid orders can leave the sales rows (revenue, paid orders, average order value and repeat rate) and the imported/new split can change, so an imported order can newly count in the dispatch row. That lowers a week's visitors and buyers and so its conversion, turns that buyer's later orders from repeat into new, can move tester orders into the sales figures, and changes the email rates and reply times."

/**
 * Each metric id and the words the note must contain because the metric reads a source an erasure or later edit changes.
 * A new metric must be listed here (a test fails otherwise), which forces a look at whether the note covers its source.
 */
export const RESTATED_COVERAGE: Record<string, readonly string[]> = {
  conversion: ["tracking rows", "visitors", "purchase events"],
  repeat_rate: ["link to the buyer", "repeat into new", "imported-payment record"],
  aov: ["refunded", "staff flags", "imported-payment record"],
  paid_orders: ["canceled", "staff flags", "imported-payment record"],
  on_time: ["returned", "imported-payment record"],
  dispatch: ["canceled", "imported-payment record"],
  out_of_stock: [],
  lost_searches: [],
  reply_time: ["order notes"],
  unsubscribe_rate: ["unsubscribe", "complaint", "list entries"],
}

export type LiveStock = { sizes: number; out: number } | null

/**
 * One pass per request: the order facts come from the caller (the sales report's own cached facts, so the numbers
 * agree with it), the rest from bounded queries over the weeks asked for. The order facts are cached up to 60 s per process
 * (as the sales report's are), so `as_of` is the request time and `orders_cached_note` says so.
 */
export async function buildFlywheel(input: {
  db: KnexLike
  facts: readonly OrderFact[]
  now: number
  weeks: number
  liveStock: LiveStock
  trackingEnabled?: boolean
  /** Days visitor events are kept (defaults to the configured retention). */
  retentionDays?: number
}): Promise<Flywheel> {
  const weeks = buildWeeks(input.now, input.weeks)
  const range = rangeOf(weeks)
  const { db } = input
  const welcomePromo = await load.loadWelcomeIsPromotional(db)
  const [visitors, dispatch, delivered, deliveryOn, stockDays, searchDays, notes, sent, suppressions] = await Promise.all([
    load.loadVisitorWeeks(db, range),
    load.loadDispatchRows(db, range),
    load.loadDeliveredRows(db, range),
    load.loadDeliveryEnabled(db),
    load.loadStockDays(db, weeks[0].from, weeks[weeks.length - 1].to),
    load.loadSearchDays(db, weeks[0].from, weeks[weeks.length - 1].to),
    load.loadOrderNotes(db, range),
    load.loadMarketingSends(db, range, welcomePromo),
    load.loadSuppressions(db, range),
  ])

  // Same exclusions as the sales report: paid, imported and tester orders are decided from its facts.
  const byId = new Map(input.facts.map((f) => [f.id, f]))
  const native = (id: string) => {
    const f = byId.get(id)
    return !!f && f.paid && !f.legacy && !f.tester && f.status !== "canceled" && f.status !== "draft"
  }
  const counted = (id: string) => {
    const f = byId.get(id)
    return !!f && f.paid && !f.tester && f.status !== "canceled" && f.status !== "draft"
  }

  // First Los Angeles day whose events are still complete. Retention keeps `retentionDays` days INCLUDING today
  // (the same arithmetic as planRetention), so the oldest kept day is today - (retentionDays - 1).
  const keptFrom = addDays(laDay(input.now), -((input.retentionDays ?? retentionDays()) - 1))
  const sales = salesMetrics(weeks, input.facts)
  const metrics: Metric[] = [
    conversionMetric(weeks, visitors, input.trackingEnabled ?? isTrackingEnabled(), keptFrom),
    sales.repeat,
    sales.aov,
    sales.orders,
    onTimeMetric(weeks, delivered.filter((d) => counted(d.order_id)), deliveryOn),
    dispatchMetric(weeks, dispatch.filter((d) => native(d.order_id))),
    outOfStockMetric(weeks, stockDays, input.liveStock),
    lostSearchMetric(weeks, searchDays),
    replyMetric(weeks, notes.filter((n) => !byId.get(n.target_id)?.tester)),
    unsubscribeMetric(weeks, sent, suppressions, welcomePromo),
  ]
  return {
    as_of: new Date(input.now).toISOString(),
    lag_note: LAG_NOTE,
    restated_note: RESTATED_NOTE,
    timezone: "America/Los_Angeles",
    weeks: weeks.map(({ key, from, to, current }) => ({ key, from, to, current })),
    metrics,
  }
}

