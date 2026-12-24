import {
  buildDailySeries,
  classifyTrend,
  confidenceLevel,
  dailyStdDev,
  dayKey,
  dayKeyFromNumber,
  dayNumber,
  dayOfWeekFactors,
  daysOfCover,
  ewmaVelocity,
  formatRate,
  inferStockoutStart,
  inStockMask,
  planReorder,
  roundToPack,
  safetyStock,
  weekdayOf,
  zForServiceLevel,
} from "../engine"

describe("days", () => {
  it("uses the Los Angeles calendar day", () => {
    // 2026-10-11 06:00 UTC is still 2026-10-10 in Los Angeles.
    expect(dayKey(Date.parse("2026-10-11T06:00:00Z"))).toBe("2026-10-10")
    expect(dayKey(Date.parse("2026-10-11T08:00:00Z"))).toBe("2026-10-11")
  })

  it("round-trips day numbers and knows weekdays", () => {
    const n = dayNumber("2026-10-12")
    expect(dayKeyFromNumber(n)).toBe("2026-10-12")
    expect(weekdayOf(n)).toBe(1) // Monday
    expect(weekdayOf(dayNumber("2026-10-11"))).toBe(0) // Sunday
  })
})

describe("series and censoring", () => {
  it("buckets sales into days and ignores sales outside the window", () => {
    expect(buildDailySeries(10, 14, [{ day: 10, units: 2 }, { day: 12, units: 1 }, { day: 12, units: 3 }, { day: 20, units: 9 }])).toEqual([2, 0, 4, 0, 0])
  })

  it("infers a stock-out from the day after the item was last in stock", () => {
    expect(inferStockoutStart({ available: 3, lastInStockDay: 5, start: 0 })).toBeNull()
    expect(inferStockoutStart({ available: 0, lastInStockDay: 5, start: 0 })).toBe(6)
    expect(inferStockoutStart({ available: 0, lastInStockDay: null, start: 2 })).toBe(2)
    expect(inferStockoutStart({ available: -1, lastInStockDay: 1, start: 4 })).toBe(4)
  })

  it("marks sale days in stock, then recorded stock, then the inferred window", () => {
    const series = [1, 0, 0, 0, 0, 1, 0]
    const recorded = new Map([[2, 0], [3, 5]])
    const mask = inStockMask({ start: 0, end: 6, series, recorded, inferredOutFrom: 4 })
    expect(mask).toEqual([true, true, false, true, false, true, false])
  })

  it("censoring: out-of-stock days do not drag the velocity down", () => {
    // 1 unit a day for 10 days, then 20 days out of stock.
    const series = [...new Array(10).fill(1), ...new Array(20).fill(0)]
    const naive = ewmaVelocity(series, series.map(() => true), 14)
    const censored = ewmaVelocity(series, series.map((_, i) => i < 10), 14)
    expect(censored.daily_rate).toBeCloseTo(1, 10)
    expect(censored.in_stock_days).toBe(10)
    expect(censored.out_of_stock_days).toBe(20)
    expect(naive.daily_rate!).toBeLessThan(0.3)
  })

  it("weights recent days more (half-life)", () => {
    const early = [5, 0, 0, 0, 0, 0, 0, 0, 0, 0]
    const late = [0, 0, 0, 0, 0, 0, 0, 0, 0, 5]
    const all = early.map(() => true)
    const a = ewmaVelocity(early, all, 3).daily_rate!
    const b = ewmaVelocity(late, all, 3).daily_rate!
    expect(b).toBeGreaterThan(a * 4)
    // A very long half-life approaches the plain average.
    expect(ewmaVelocity(early, all, 1e9).daily_rate).toBeCloseTo(0.5, 6)
    expect(ewmaVelocity(early, all, 3).simple_rate).toBeCloseTo(0.5, 10)
  })

  it("has no rate when the item was never in stock", () => {
    const v = ewmaVelocity([0, 0, 0], [false, false, false], 14)
    expect(v.daily_rate).toBeNull()
    expect(v.in_stock_days).toBe(0)
  })

  it("floors the daily spread at the Poisson value", () => {
    expect(dailyStdDev([1, 1, 1, 1], [true, true, true, true], 1)).toBeCloseTo(1, 10)
    expect(dailyStdDev([0, 10, 0, 10], [true, true, true, true], 5)).toBeCloseTo(Math.sqrt(100 / 3), 6)
  })
})

describe("day-of-week factors", () => {
  it("stay off until there is enough history and volume", () => {
    expect(dayOfWeekFactors(new Array(30).fill(20), 0)).toBeNull()
    expect(dayOfWeekFactors(new Array(70).fill(1), 0)).toBeNull()
  })

  it("reshape the week without changing its total", () => {
    const start = dayNumber("2026-06-01") // a Monday
    const series = Array.from({ length: 70 }, (_, i) => (weekdayOf(start + i) === 5 ? 20 : 5)) // Fridays busy
    const f = dayOfWeekFactors(series, start)!
    expect(f).not.toBeNull()
    expect(f.reduce((a, b) => a + b, 0) / 7).toBeCloseTo(1, 10)
    expect(f[5]).toBeGreaterThan(f[1])
  })
})

describe("coverage", () => {
  it("is available / daily rate", () => {
    expect(daysOfCover(10, 2)).toBe(5)
    expect(daysOfCover(0, 2)).toBe(0)
    expect(daysOfCover(10, 0)).toBeNull()
    expect(daysOfCover(10, null)).toBeNull()
    expect(daysOfCover(1e9, 0.0001)).toBe(365)
  })

  it("walks forward through weekday factors when given", () => {
    const flat = new Array(7).fill(1)
    expect(daysOfCover(10, 2, flat, 0)).toBeCloseTo(5, 10)
    const busySunday = [3, 0.5, 0.5, 0.5, 0.5, 1.5, 0.5]
    // Starting on a Sunday: day 0 needs 6, day 1 needs 1, then 1, 1, 1 -> 10 used after 5 days.
    expect(daysOfCover(10, 2, busySunday, dayNumber("2026-10-11"))).toBeCloseTo(5, 10)
  })
})

describe("safety stock and reorder quantity", () => {
  it("z for common service levels", () => {
    expect(zForServiceLevel(0.5)).toBe(0)
    expect(zForServiceLevel(0.95)).toBeCloseTo(1.6449, 3)
    expect(zForServiceLevel(0.99)).toBeCloseTo(2.3263, 3)
    expect(zForServiceLevel(0.2)).toBe(0) // clamped to 0.5
  })

  it("safety stock = z x sigma x sqrt(lead time)", () => {
    expect(safetyStock(2, 9, 0.95)).toBeCloseTo(1.6449 * 2 * 3, 2)
    expect(safetyStock(0, 9, 0.95)).toBe(0)
  })

  it("rounds up to whole units and to pack sizes", () => {
    expect(roundToPack(0)).toBe(0)
    expect(roundToPack(-3, 6)).toBe(0)
    expect(roundToPack(4.2)).toBe(5)
    expect(roundToPack(4.2, 6)).toBe(6)
    expect(roundToPack(13, 6)).toBe(18)
    expect(roundToPack(12, 6)).toBe(12)
    expect(roundToPack(3.0000000001)).toBe(3)
  })

  it("order-up-to: reorders below the reorder point and fills to the coverage target", () => {
    // ~9/week = 9/7 per day; 4 days of stock left; lead time 7; review 7; coverage 21.
    const rate = 9 / 7
    const plan = planReorder({
      dailyRate: rate,
      sigmaDaily: Math.sqrt(rate),
      position: Math.round(rate * 4),
      leadTimeDays: 7,
      coverageDays: 21,
      reviewDays: 7,
      serviceLevel: 0.95,
    })
    const ss = 1.6449 * Math.sqrt(rate) * Math.sqrt(7)
    expect(plan.safety_stock).toBeCloseTo(ss, 2)
    expect(plan.reorder_point).toBeCloseTo(rate * 14 + ss, 2)
    expect(plan.order_up_to).toBeCloseTo(rate * 28 + ss, 2)
    expect(plan.needs_reorder).toBe(true)
    expect(plan.quantity).toBe(Math.ceil(rate * 28 + ss - 5))
  })

  it("does not reorder above the reorder point, and never for zero demand", () => {
    const base = { sigmaDaily: 1, leadTimeDays: 7, coverageDays: 21, reviewDays: 7, serviceLevel: 0.95 }
    expect(planReorder({ ...base, dailyRate: 1, position: 100 }).needs_reorder).toBe(false)
    expect(planReorder({ ...base, dailyRate: 0, position: 0 }).needs_reorder).toBe(false)
  })

  it("rounds the order to the pack size", () => {
    const plan = planReorder({ dailyRate: 1, sigmaDaily: 0, position: 0, leadTimeDays: 7, coverageDays: 21, reviewDays: 7, serviceLevel: 0.95, packSize: 12 })
    expect(plan.quantity).toBe(36) // need 28 -> 3 packs of 12
  })

  it("conservative (low confidence): the low-stock level replaces the statistical safety stock", () => {
    const base = { dailyRate: 0.1, sigmaDaily: 5, leadTimeDays: 7, coverageDays: 21, reviewDays: 7, serviceLevel: 0.99 }
    const plan = planReorder({ ...base, position: 5, conservative: true, lowStockThreshold: 5 })
    expect(plan.safety_stock).toBe(5)
    expect(plan.needs_reorder).toBe(true)
    expect(plan.quantity).toBe(Math.ceil(0.1 * 28)) // up to 5 + 2.8, from 5
    // Without a threshold it orders only the cover target, no buffer.
    const bare = planReorder({ ...base, position: 0, conservative: true, lowStockThreshold: 0 })
    expect(bare.safety_stock).toBe(0)
    expect(bare.quantity).toBe(3)
  })
})

describe("trends", () => {
  it("classifies rising, falling, steady and insufficient", () => {
    expect(classifyTrend({ recentUnits: 9, priorUnits: 3, recentInStockDays: 28, priorInStockDays: 28 })).toBe("rising")
    expect(classifyTrend({ recentUnits: 1, priorUnits: 8, recentInStockDays: 28, priorInStockDays: 28 })).toBe("falling")
    expect(classifyTrend({ recentUnits: 5, priorUnits: 5, recentInStockDays: 28, priorInStockDays: 28 })).toBe("steady")
    expect(classifyTrend({ recentUnits: 1, priorUnits: 0, recentInStockDays: 28, priorInStockDays: 28 })).toBe("insufficient")
    // Rates are per in-stock day: the same units over fewer in-stock days is a higher rate.
    expect(classifyTrend({ recentUnits: 4, priorUnits: 4, recentInStockDays: 7, priorInStockDays: 28 })).toBe("rising")
    expect(classifyTrend({ recentUnits: 9, priorUnits: 3, recentInStockDays: 28, priorInStockDays: 3 })).toBe("insufficient")
  })
})

describe("confidence", () => {
  it("grows with sample size", () => {
    expect(confidenceLevel({ orders: 2, inStockDays: 113, units: 8 })).toBe("low")
    expect(confidenceLevel({ orders: 4, inStockDays: 28, units: 4 })).toBe("medium")
    expect(confidenceLevel({ orders: 4, inStockDays: 20, units: 4 })).toBe("low")
    expect(confidenceLevel({ orders: 12, inStockDays: 56, units: 20 })).toBe("high")
    expect(confidenceLevel({ orders: 30, inStockDays: 40, units: 90 })).toBe("medium")
  })

  it("formats weekly rates for people", () => {
    expect(formatRate(0)).toBe("0")
    expect(formatRate(0.34)).toBe("0.3")
    expect(formatRate(9.04)).toBe("9")
    expect(formatRate(12.6)).toBe("13")
  })
})
