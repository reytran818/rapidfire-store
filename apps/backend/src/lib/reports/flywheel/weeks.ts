import { addDays, laDay, laDayStart } from "../../visitor-tracking/days"

// America/Los_Angeles weeks, Monday start. A week is keyed by its Monday ("YYYY-MM-DD").

export const MAX_WEEKS = 26
export const DEFAULT_WEEKS = 8

export type Week = {
  /** The Monday, YYYY-MM-DD. */
  key: string
  /** Inclusive first and last Los Angeles day (Monday and Sunday). */
  from: string
  to: string
  /** [start, end) as instants. */
  start: Date
  end: Date
  /** The week that contains today (still running). */
  current: boolean
}

/** The Monday of the week containing a Los Angeles day. */
export function weekStartOf(day: string): string {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay() // 0 = Sunday
  return addDays(day, -((dow + 6) % 7))
}

/** The week key of an instant, in Los Angeles time. */
export function weekKeyOf(at: Date | string | number): string {
  return weekStartOf(laDay(new Date(at)))
}

/** `count` weeks ending with the week that contains `now`, oldest first. */
export function buildWeeks(now: number, count: number = DEFAULT_WEEKS): Week[] {
  const n = Math.min(MAX_WEEKS, Math.max(1, Math.floor(count) || DEFAULT_WEEKS))
  const thisMonday = weekStartOf(laDay(now))
  const weeks: Week[] = []
  for (let i = n - 1; i >= 0; i--) {
    const key = addDays(thisMonday, -7 * i)
    const to = addDays(key, 6)
    weeks.push({ key, from: key, to, start: laDayStart(key), end: laDayStart(addDays(to, 1)), current: i === 0 })
  }
  return weeks
}

export function rangeOf(weeks: readonly Week[]): { start: Date; end: Date } {
  return { start: weeks[0].start, end: weeks[weeks.length - 1].end }
}
