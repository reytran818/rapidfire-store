import { mulDivRound, toSafeNumber } from "./micro"

// Running costs: the people and things that cost money whatever is sold. Each entry is spread evenly over the days it
// applies. Amounts are micro-cents. Pay lives only here, never in staff metadata and never tied to a store login.

export type PayBasis = "monthly" | "weekly" | "hourly" | "yearly" | "daily" | "percent_of_sales"

export type OperatingCost = {
  id: string
  kind: "va" | "other"
  name: string
  basis: PayBasis
  /** Micro-cents per month/week/hour/year/day, or for percent_of_sales: basis points (1% = 100). */
  amount: number
  /** hourly only */
  hours_per_week: number | null
  /** Inclusive YYYY-MM-DD. */
  start_date: string
  end_date: string | null
}

const dayNumber = (day: string) => Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) / 86_400_000
const daysInMonth = (day: string) => new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7), 0)).getUTCDate()

export function eachDay(from: string, to: string, limit = 3700): string[] {
  const out: string[] = []
  for (let n = dayNumber(from); n <= dayNumber(to) && out.length < limit; n++) out.push(new Date(n * 86_400_000).toISOString().slice(0, 10))
  return out
}

/** The cost of one day as an exact fraction numerator/denominator (micro-cents). */
function perDay(cost: OperatingCost, day: string): { n: bigint; d: bigint } {
  const amount = BigInt(cost.amount)
  switch (cost.basis) {
    case "monthly": return { n: amount, d: BigInt(daysInMonth(day)) }
    case "weekly": return { n: amount, d: 7n }
    case "daily": return { n: amount, d: 1n }
    case "yearly": return { n: amount, d: BigInt(isLeap(+day.slice(0, 4)) ? 366 : 365) }
    case "hourly": return { n: amount * BigInt(Math.round((cost.hours_per_week ?? 0) * 100)), d: 700n }
    case "percent_of_sales": return { n: 0n, d: 1n }
  }
}
const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0

/** Cost of one entry over inclusive days (percent-of-sales entries are priced from revenue, not days). */
export function costOverRange(cost: OperatingCost, from: string, to: string, revenueCents = 0): number {
  if (cost.basis === "percent_of_sales") {
    const days = eachDay(from, to).filter((d) => d >= cost.start_date && (!cost.end_date || d <= cost.end_date))
    if (days.length === 0) return 0
    // revenue is for the whole range; applied in full when the entry covers the range, else pro rata by covered days
    const all = eachDay(from, to).length
    return toSafeNumber(mulDivRound(BigInt(revenueCents) * 1_000_000n * BigInt(cost.amount) * BigInt(days.length), 1n, 10_000n * BigInt(all)))
  }
  // Sum fractions with a common denominator: lcm of 28..31, 7, 1, 365/366, 700 -> accumulate exactly as rationals.
  let num = 0n
  let den = 1n
  for (const day of eachDay(from, to)) {
    if (day < cost.start_date || (cost.end_date && day > cost.end_date)) continue
    const f = perDay(cost, day)
    num = num * f.d + f.n * den
    den = den * f.d
    const g = gcd(num < 0n ? -num : num, den)
    if (g > 1n) {
      num /= g
      den /= g
    }
  }
  return toSafeNumber(mulDivRound(num, 1n, den))
}

function gcd(a: bigint, b: bigint): bigint {
  while (b) [a, b] = [b, a % b]
  return a || 1n
}

export function summarizeRunning(costs: readonly OperatingCost[], from: string, to: string, revenueCents: number) {
  const lines = costs.map((c) => ({ id: c.id, kind: c.kind, name: c.name, basis: c.basis, micro: costOverRange(c, from, to, revenueCents) }))
  const sum = (kind: "va" | "other") => lines.filter((l) => l.kind === kind).reduce((s, l) => s + l.micro, 0)
  return { lines, va_micro: sum("va"), other_micro: sum("other"), total_micro: sum("va") + sum("other") }
}

/** About what one entry costs per month (for display only; reports use the exact daily spread). Null for percent-of-sales. */
export function approxMonthlyMicro(cost: Pick<OperatingCost, "basis" | "amount" | "hours_per_week">): number | null {
  const amount = BigInt(cost.amount)
  switch (cost.basis) {
    case "monthly": return toSafeNumber(amount)
    case "weekly": return toSafeNumber(mulDivRound(amount, 52n, 12n))
    case "daily": return toSafeNumber(mulDivRound(amount, 365n, 12n))
    case "yearly": return toSafeNumber(mulDivRound(amount, 1n, 12n))
    case "hourly": return toSafeNumber(mulDivRound(amount * BigInt(Math.round((cost.hours_per_week ?? 0) * 100)) * 52n, 1n, 1200n))
    case "percent_of_sales": return null
  }
}
