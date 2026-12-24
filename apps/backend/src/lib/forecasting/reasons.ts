import { formatRate, MAX_COVER_DAYS, wholeDays } from "./engine"
import type { ForecastItem } from "./types"

// Plain-language reasons. Templated from the numbers only: no product claims,
// and low-confidence numbers are always worded as rough ("~", "low confidence")
// or shown as the raw count they come from.

const ARROW = "→"
const DOT = " · "

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`
}

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

/** Daily rates are small: two decimals under 1 a day ("0.01"), one above. */
function dailyText(n: number): string {
  return n < 1 ? String(Math.round(n * 100) / 100) : String(round1(n))
}

/** "4 days left", "under 1 day left", "a year or more of stock". */
export function coverText(days: number | null): string {
  if (days === null) return "no sales to measure cover"
  if (days >= MAX_COVER_DAYS) return "a year or more of stock"
  if (days < 1) return "under 1 day left"
  return `${plural(wholeDays(days) as number, "day")} left`
}

/** "93 days of cover" (for the low-confidence wording). */
function coverDaysText(days: number | null): string {
  if (days === null) return "no sales to measure cover"
  if (days >= MAX_COVER_DAYS) return "a year or more of cover"
  if (days < 1) return "under 1 day of cover"
  return `${plural(wholeDays(days) as number, "day")} of cover`
}

function money(value: number | null): string | null {
  if (value === null) return null
  return `$${Math.round(value).toLocaleString("en-US")}`
}

function salesText(item: ForecastItem): string {
  if (item.rate_source === "category_average") {
    return `New, no sales yet${DOT}category average ~${formatRate(item.weekly_rate ?? 0)}${item.unit_label === "g" ? " g" : ""}/week (low confidence)`
  }
  if (item.units_sold === 0) return `No sales in ${plural(item.history_days, "day")}`
  if (item.confidence === "low") {
    return `Sold ${item.units_sold} in ${plural(item.history_days, "day")} (${plural(item.paid_orders, "order")}, low confidence)`
  }
  return `Sells ~${formatRate(item.weekly_rate ?? 0)}${item.unit_label === "g" ? " g" : ""}/week`
}

/** The one-line reason for the table and the CSV, plus the step-by-step reasoning. */
export function describeItem(item: ForecastItem, ctx: { z: number; halfLife: number }): { reason: string; reasoning: string[] } {
  // "3 pool units", "1 pool unit"; plain counts for ordinary items.
  const qty = (n: number) => (item.unit_label === "g" ? `${n} g` : item.is_pool ? `${n} pool unit${n === 1 ? "" : "s"}` : String(n))
  const parts: string[] = []
  const flags = new Set(item.flags)

  if (flags.has("dead_stock")) {
    const since = item.days_since_last_sale === null
      ? `No sale in ${plural(item.history_days, "day")} of history`
      : `No sale in ${plural(item.days_since_last_sale, "day")}`
    parts.push(since, `${qty(item.available)} in stock`)
    const value = money(item.retail_value)
    if (value) parts.push(`~${value} at retail`)
  } else {
    parts.push(salesText(item))
    if (item.available <= 0) {
      parts.push("out of stock")
    } else if (item.daily_rate && item.daily_rate > 0) {
      parts.push(
        item.confidence === "low"
          ? `${qty(item.available)} left (~${coverDaysText(item.days_of_cover)})`
          : coverText(item.days_of_cover)
      )
    } else {
      parts.push(`${qty(item.available)} in stock`)
    }
    if (item.needs_reorder) {
      parts.push(
        item.threshold_triggered
          ? `at or below low-stock level ${item.low_stock_threshold}${DOT}lead time ${plural(item.lead_time_days, "day")} ${ARROW} order ${qty(item.suggested_qty)}`
          : `lead time ${plural(item.lead_time_days, "day")} ${ARROW} order ${qty(item.suggested_qty)}`
      )
    } else if (flags.has("slow_mover")) {
      parts.push("slow mover, no order needed")
    } else if (item.available <= 0 && item.units_sold === 0 && item.abandoned_cart_units === 0 && item.rate_source !== "category_average") {
      parts.push("no demand seen, not suggested")
    }
  }
  if (item.abandoned_cart_units > 0) parts.push(`${qty(item.abandoned_cart_units)} in abandoned carts`)

  const reasoning: string[] = []
  if (item.rate_source === "category_average") {
    reasoning.push(
      `New product with no sales: the rate is half its category's average, ~${dailyText(item.daily_rate ?? 0)}${item.unit_label === "g" ? " g" : ""}/day. Treat it as a rough guide.`
    )
  } else {
    const outNote = item.out_of_stock_days > 0
      ? ` It was out of stock ${plural(item.out_of_stock_days, "day")}${item.stockout_inferred ? " (partly inferred from zero stock since its last sale)" : ""}; those days are left out because nobody could buy it.`
      : ""
    reasoning.push(
      `Sold ${qty(item.units_sold)} in ${plural(item.paid_orders, "paid order")} over ${plural(item.history_days, "day")} of history (${plural(item.in_stock_days, "in-stock day")}).${outNote}`
    )
    if (item.daily_rate !== null) {
      reasoning.push(
        `Recent days count more (half-life ${plural(ctx.halfLife, "day")}): ~${dailyText(item.daily_rate)}/day, ~${formatRate(item.weekly_rate ?? 0)}${item.unit_label === "g" ? " g" : ""}/week.`
      )
    }
  }
  reasoning.push(
    `Available ${qty(item.available)} (stocked ${item.stocked}, reserved ${item.reserved}), incoming ${item.incoming}: ${coverText(item.days_of_cover)}.`
  )
  reasoning.push(
    `Lead time ${plural(item.lead_time_days, "day")} (${item.lead_time_source === "brand" ? "brand setting" : "default"}), buying every ${plural(item.review_days, "day")}, target cover ${plural(item.coverage_days, "day")} after delivery.`
  )
  if (item.confidence === "low") {
    reasoning.push(
      item.safety_stock > 0
        ? `Low confidence, so no statistical safety stock: the low-stock level (${item.low_stock_threshold}, ${item.threshold_source === "product" ? "set on the product" : "default"}) is kept as the buffer instead.`
        : `Low confidence, so no safety stock${item.flags.includes("dead_stock") ? " (dead stock never gets a buffer)" : item.units_sold === 0 && item.abandoned_cart_units === 0 ? " (no demand seen)" : " (the history says the stock on hand lasts a while)"}.`
    )
  } else {
    reasoning.push(
      `Safety stock ${round1(item.safety_stock)} for a ${Math.round(item.service_level * 100)}% service level (z ${round1(ctx.z)}, daily spread ${round1(item.sigma_daily)}).`
    )
  }
  const packNote = item.pack_size && item.pack_size > 1 ? `, rounded up to packs of ${item.pack_size}` : ""
  reasoning.push(
    item.needs_reorder
      ? `Reorder point ${round1(item.reorder_point)}, order-up-to ${round1(item.order_up_to)}: order ${qty(item.suggested_qty)}${packNote}.`
      : `Reorder point ${round1(item.reorder_point)}: no order needed now.`
  )
  if (item.trend === "rising" || item.trend === "falling") {
    reasoning.push(`Trend ${item.trend}: ${item.recent_units} in the last 28 days vs ${item.prior_units} in the 28 days before.`)
  }
  if (item.abandoned_cart_units > 0) {
    reasoning.push(`${qty(item.abandoned_cart_units)} sit in carts abandoned in the last 30 days (a demand signal, not counted as sales).`)
  }
  reasoning.push(`Confidence ${item.confidence}: ${item.confidence_note}`)

  if (item.removed_quantity) reasoning.push(`${qty(item.removed_quantity)} removed from stock in the history window; excluded from sales and demand.`)
  return { reason: parts.join(DOT), reasoning }
}
