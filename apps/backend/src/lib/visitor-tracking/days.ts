import { BUSINESS_TZ } from "./config"

// Days are America/Los_Angeles calendar days (like the forecasting module), as
// "YYYY-MM-DD" strings. Intl follows DST and does not depend on the server TZ.

const dayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: BUSINESS_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
})

/** The Los Angeles calendar day of an instant, "YYYY-MM-DD". */
export function laDay(at: Date | number): string {
  return dayFormat.format(typeof at === "number" ? new Date(at) : at)
}

/** Adds (or subtracts) whole calendar days to a "YYYY-MM-DD" string. */
export function addDays(day: string, delta: number): string {
  const [y, m, d] = day.split("-").map(Number)
  const date = new Date(Date.UTC(y, m - 1, d + delta))
  return date.toISOString().slice(0, 10)
}

/** The instant a Los Angeles day starts (00:00 local), as a UTC Date. DST-safe. */
export function laDayStart(day: string): Date {
  const [y, m, d] = day.split("-").map(Number)
  // Start from UTC midnight of that date; LA is 7 or 8 hours behind, so local midnight is
  // 07:00 or 08:00 UTC. Try both and keep the one whose LA day is `day` and whose previous second is the day before.
  for (const hour of [7, 8]) {
    const candidate = new Date(Date.UTC(y, m - 1, d, hour, 0, 0))
    if (laDay(candidate) === day && laDay(new Date(candidate.getTime() - 1000)) !== day) {
      return candidate
    }
  }
  return new Date(Date.UTC(y, m - 1, d, 8, 0, 0))
}

/** Every day from `from` to `to` inclusive. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = []
  for (let day = from; day <= to; day = addDays(day, 1)) {
    out.push(day)
    if (out.length > 4000) break
  }
  return out
}
