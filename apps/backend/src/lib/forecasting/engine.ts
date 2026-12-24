import { BUSINESS_TZ, CONFIDENCE_RULES, DOW_MIN_DAYS, DOW_MIN_UNITS, TREND_FALL_RATIO, TREND_MIN_UNITS, TREND_RISE_RATIO } from "./config"

// Pure forecasting arithmetic. No I/O, no clock: every input is passed in, so
// each function is unit tested on its own (src/lib/forecasting/__tests__).
//
// Days are calendar days in the business time zone, handled as integers
// ("day numbers" = days since 1970-01-01) so arithmetic never trips on DST.

export const DAY_MS = 86_400_000

const dayFormatters = new Map<string, Intl.DateTimeFormat>()

/** YYYY-MM-DD of an instant in the given time zone. */
export function dayKey(time: number, timeZone: string = BUSINESS_TZ): string {
  let fmt = dayFormatters.get(timeZone)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
    dayFormatters.set(timeZone, fmt)
  }
  return fmt.format(new Date(time))
}

/** "2026-10-11" -> days since 1970-01-01. */
export function dayNumber(key: string): number {
  const [y, m, d] = key.split("-").map(Number)
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS)
}

export function dayKeyFromNumber(n: number): string {
  return new Date(n * DAY_MS).toISOString().slice(0, 10)
}

/** 0 = Sunday ... 6 = Saturday. 1970-01-01 was a Thursday. */
export function weekdayOf(n: number): number {
  return (((n + 4) % 7) + 7) % 7
}

// ---------------------------------------------------------------------------
// Series and censoring
// ---------------------------------------------------------------------------

export type DailySale = { day: number; units: number }

/** Units per day from `start` to `end` inclusive (day numbers). Sales outside the range are ignored. */
export function buildDailySeries(start: number, end: number, sales: DailySale[]): number[] {
  const length = Math.max(0, end - start + 1)
  const series = new Array<number>(length).fill(0)
  for (const sale of sales) {
    const i = sale.day - start
    if (i >= 0 && i < length && sale.units > 0) series[i] += sale.units
  }
  return series
}

/**
 * When stock is zero now, the item has been out since the day after it was
 * last known to be in stock: its last sale (stock only falls through sales,
 * so nothing was on the shelf after the last unit went) or its last recorded
 * observation with stock, whichever is later. Never seen in stock and zero
 * now: out for the whole window. Stock above zero: no inferred stock-out.
 * Recorded daily stock (the nightly job's observations) always wins over this
 * inference for the days it covers.
 */
export function inferStockoutStart(input: {
  available: number
  lastInStockDay: number | null
  start: number
}): number | null {
  if (input.available > 0) return null
  if (input.lastInStockDay === null) return input.start
  return Math.max(input.start, input.lastInStockDay + 1)
}

/**
 * true = the item could be bought that day. Order of evidence: a sale that
 * day (it was in stock), then a recorded observation (available > 0), then the
 * inferred stock-out window, else assumed in stock.
 */
export function inStockMask(input: {
  start: number
  end: number
  series: number[]
  recorded?: Map<number, number>
  inferredOutFrom?: number | null
}): boolean[] {
  const mask: boolean[] = []
  for (let day = input.start; day <= input.end; day++) {
    const i = day - input.start
    if ((input.series[i] ?? 0) > 0) {
      mask.push(true)
      continue
    }
    const observed = input.recorded?.get(day)
    if (observed !== undefined) {
      mask.push(observed > 0)
      continue
    }
    const out = input.inferredOutFrom !== null && input.inferredOutFrom !== undefined && day >= input.inferredOutFrom
    mask.push(!out)
  }
  return mask
}

// ---------------------------------------------------------------------------
// Velocity
// ---------------------------------------------------------------------------

export type Velocity = {
  /** Units per in-stock day, recent days weighted more; null when the item was never in stock in the window. */
  daily_rate: number | null
  /** Plain units sold over in-stock days (unweighted), for comparison. */
  simple_rate: number | null
  units: number
  in_stock_days: number
  out_of_stock_days: number
}

/**
 * Exponentially weighted mean of daily units over IN-STOCK days only.
 * Weight of a day = 0.5^(age / half-life), age 0 = the last day of the series.
 * Out-of-stock days are dropped (censored demand: a zero there means "could
 * not buy", not "did not want"), so a stock-out never drags the rate down.
 */
export function ewmaVelocity(series: number[], inStock: boolean[], halfLifeDays: number): Velocity {
  const n = series.length
  const decay = Math.log(2) / Math.max(halfLifeDays, 1e-6)
  let weighted = 0
  let weights = 0
  let units = 0
  let inStockDays = 0
  for (let i = 0; i < n; i++) {
    if (!inStock[i]) continue
    const age = n - 1 - i
    const w = Math.exp(-decay * age)
    weighted += w * series[i]
    weights += w
    units += series[i]
    inStockDays++
  }
  // Units sold on days the mask calls out of stock cannot exist (a sale marks
  // the day in stock), so `units` is the total sold in the window.
  return {
    daily_rate: inStockDays > 0 ? weighted / weights : null,
    simple_rate: inStockDays > 0 ? units / inStockDays : null,
    units,
    in_stock_days: inStockDays,
    out_of_stock_days: n - inStockDays,
  }
}

/**
 * Standard deviation of daily demand over in-stock days, floored at the
 * Poisson value sqrt(mean): with a handful of sales the sample variance is
 * meaningless, and sparse retail demand is at least that noisy.
 */
export function dailyStdDev(series: number[], inStock: boolean[], mean: number): number {
  let sum = 0
  let count = 0
  for (let i = 0; i < series.length; i++) {
    if (!inStock[i]) continue
    sum += (series[i] - mean) ** 2
    count++
  }
  const variance = count > 1 ? sum / (count - 1) : 0
  return Math.sqrt(Math.max(variance, Math.max(mean, 0)))
}

/**
 * Day-of-week factors from the store's total daily sales, only once there is
 * enough data (DOW_MIN_DAYS of history and DOW_MIN_UNITS units); otherwise
 * null and every day counts the same. Factors are clamped to 0.5..2 and
 * normalised to average 1, so they reshape the week without changing its total.
 */
export function dayOfWeekFactors(
  storeSeries: number[],
  start: number,
  minDays = DOW_MIN_DAYS,
  minUnits = DOW_MIN_UNITS
): number[] | null {
  const total = storeSeries.reduce((a, b) => a + b, 0)
  if (storeSeries.length < minDays || total < minUnits) return null
  const sums = new Array<number>(7).fill(0)
  const counts = new Array<number>(7).fill(0)
  storeSeries.forEach((units, i) => {
    const wd = weekdayOf(start + i)
    sums[wd] += units
    counts[wd]++
  })
  const overall = total / storeSeries.length
  if (overall <= 0) return null
  const raw = sums.map((s, wd) => Math.min(2, Math.max(0.5, counts[wd] ? s / counts[wd] / overall : 1)))
  const mean = raw.reduce((a, b) => a + b, 0) / 7
  return raw.map((f) => f / mean)
}

// ---------------------------------------------------------------------------
// Coverage, safety stock, reorder quantity
// ---------------------------------------------------------------------------

/** Longest cover reported; beyond this it is "a year or more". */
export const MAX_COVER_DAYS = 365

/**
 * Days until `available` runs out at `dailyRate`. null when nothing sells
 * (infinite cover). With day-of-week factors it walks forward day by day from
 * `fromDay`, otherwise it is simply available / daily rate.
 */
export function daysOfCover(
  available: number,
  dailyRate: number | null,
  factors?: number[] | null,
  fromDay?: number
): number | null {
  if (dailyRate === null || dailyRate <= 0) return null
  if (available <= 0) return 0
  if (!factors || fromDay === undefined) return Math.min(MAX_COVER_DAYS, available / dailyRate)
  let left = available
  for (let d = 0; d < MAX_COVER_DAYS; d++) {
    const need = dailyRate * factors[weekdayOf(fromDay + d)]
    if (need >= left) return d + (need > 0 ? left / need : 0)
    left -= need
  }
  return MAX_COVER_DAYS
}

/**
 * Inverse of the standard normal CDF (Acklam's rational approximation,
 * relative error below 1.2e-9). The service level is clamped to 0.5..0.999.
 */
export function zForServiceLevel(level: number): number {
  const p = Math.min(0.999, Math.max(0.5, level))
  if (p === 0.5) return 0
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239]
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572]
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783]
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416]
  const pHigh = 1 - 0.02425
  if (p > pHigh) {
    const q = Math.sqrt(-2 * Math.log(1 - p))
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  }
  const q = p - 0.5
  const r = q * q
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
    (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
}

/** Safety stock = z(service level) x daily std dev x sqrt(lead time days). */
export function safetyStock(sigmaDaily: number, leadTimeDays: number, serviceLevel: number): number {
  if (sigmaDaily <= 0 || leadTimeDays <= 0) return 0
  return zForServiceLevel(serviceLevel) * sigmaDaily * Math.sqrt(leadTimeDays)
}

/** Rounds a positive need UP to whole units, and to a multiple of the pack size when one is known. */
export function roundToPack(quantity: number, packSize?: number | null): number {
  if (!(quantity > 0)) return 0
  if (!packSize || packSize <= 0) return Math.ceil(quantity - 1e-9)
  return Math.ceil(quantity / packSize - 1e-9) * packSize
}

export type ReorderPlan = {
  safety_stock: number
  /** Position at or below which the item must be ordered at this review. */
  reorder_point: number
  /** The order-up-to level S. */
  order_up_to: number
  /** max(0, S - position), rounded up to the pack size. */
  quantity: number
  needs_reorder: boolean
}

/**
 * Periodic-review order-up-to policy.
 *  - reorder point = rate x (lead time + review period) + safety stock: at or
 *    below it, waiting for the next weekly review would risk a stock-out.
 *  - order-up-to S = rate x (lead time + max(target coverage, review period)) + safety stock:
 *    when the order arrives there are about `coverage` days left plus the buffer.
 *  - quantity = S - position (available + incoming), rounded up to the pack.
 * `conservative` (low confidence) replaces the statistical safety stock, which
 * would be built on noise, with the low-stock threshold as a fixed buffer
 * (0 when the caller decides the threshold does not apply).
 */
export function planReorder(input: {
  dailyRate: number
  sigmaDaily: number
  position: number
  leadTimeDays: number
  coverageDays: number
  reviewDays: number
  serviceLevel: number
  packSize?: number | null
  conservative?: boolean
  lowStockThreshold?: number
}): ReorderPlan {
  const rate = Math.max(0, input.dailyRate)
  const ss = input.conservative
    ? Math.max(0, input.lowStockThreshold ?? 0)
    : safetyStock(input.sigmaDaily, input.leadTimeDays, input.serviceLevel)
  const reorderPoint = rate * (input.leadTimeDays + input.reviewDays) + ss
  const cover = Math.max(input.coverageDays, input.reviewDays)
  const orderUpTo = rate * (input.leadTimeDays + cover) + ss
  // No demand: never reorder, except a low-confidence item kept at its
  // threshold (demand was seen, e.g. abandoned carts, but no rate yet).
  const triggered = (rate > 0 || (input.conservative === true && ss > 0)) && input.position <= reorderPoint
  const quantity = triggered ? roundToPack(orderUpTo - input.position, input.packSize) : 0
  return {
    safety_stock: ss,
    reorder_point: reorderPoint,
    order_up_to: orderUpTo,
    quantity,
    needs_reorder: triggered && quantity > 0,
  }
}

// ---------------------------------------------------------------------------
// Trends and confidence
// ---------------------------------------------------------------------------

export type Trend = "rising" | "falling" | "steady" | "insufficient"

/**
 * Compares the rate per in-stock day of the recent window with the window
 * before it. A trend needs TREND_MIN_UNITS units in the window that defines it
 * and at least 7 in-stock days in both windows.
 */
export function classifyTrend(input: {
  recentUnits: number
  priorUnits: number
  recentInStockDays: number
  priorInStockDays: number
}): Trend {
  if (input.recentInStockDays < 7 || input.priorInStockDays < 7) return "insufficient"
  const recent = input.recentUnits / input.recentInStockDays
  const prior = input.priorUnits / input.priorInStockDays
  if (input.recentUnits >= TREND_MIN_UNITS && recent >= prior * TREND_RISE_RATIO && recent > prior) return "rising"
  if (input.priorUnits >= TREND_MIN_UNITS && recent <= prior * TREND_FALL_RATIO) return "falling"
  if (input.recentUnits + input.priorUnits < TREND_MIN_UNITS) return "insufficient"
  return "steady"
}

export type Confidence = "low" | "medium" | "high"

/** Confidence from sample size: distinct paid orders, in-stock days observed and units sold. */
export function confidenceLevel(input: { orders: number; inStockDays: number; units: number }): Confidence {
  const { high, medium } = CONFIDENCE_RULES
  if (input.orders >= high.orders && input.inStockDays >= high.in_stock_days && input.units >= high.units) return "high"
  if (input.orders >= medium.orders && input.inStockDays >= medium.in_stock_days && input.units >= medium.units) return "medium"
  return "low"
}

// ---------------------------------------------------------------------------
// Display helpers (shared by reasons, the brief and the CSV)
// ---------------------------------------------------------------------------

/** Weekly rate for people: one decimal under 10, whole numbers above. */
export function formatRate(weekly: number): string {
  if (weekly <= 0) return "0"
  if (weekly < 10) return String(Math.round(weekly * 10) / 10)
  return String(Math.round(weekly))
}

/** Whole days, never negative; null stays null. */
export function wholeDays(days: number | null): number | null {
  return days === null ? null : Math.max(0, Math.floor(days))
}
