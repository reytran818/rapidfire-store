// Rating summary of APPROVED reviews only (callers pass approved ratings; nothing pending or rejected is ever counted).

export type RatingSummary = {
  count: number
  /** One decimal, e.g. 4.3; null when there are no reviews. */
  average: number | null
  /** index 0 = one star ... index 4 = five stars */
  histogram: [number, number, number, number, number]
}

export function summariseRatings(ratings: Array<number | null | undefined>): RatingSummary {
  const histogram: RatingSummary["histogram"] = [0, 0, 0, 0, 0]
  let sum = 0
  let count = 0
  for (const r of ratings) {
    if (typeof r !== "number" || !Number.isInteger(r) || r < 1 || r > 5) continue
    histogram[r - 1]++
    sum += r
    count++
  }
  return { count, average: count ? Math.round((sum / count) * 10) / 10 : null, histogram }
}
