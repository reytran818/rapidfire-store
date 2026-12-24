import { BUSINESS_TZ } from "./config"

// Wall-clock time in the business time zone (America/Los_Angeles). Cron runs in
// the SERVER's time zone (the VPS is in Romania), so the jobs wake often and act
// only when this clock says so. Intl follows DST and does not depend on TZ.

export type BusinessClock = { weekday: string; hour: number; minute: number }

export function businessClock(now: number, timeZone: string = BUSINESS_TZ): BusinessClock {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(now))
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ""
  return { weekday: get("weekday"), hour: Number(get("hour")), minute: Number(get("minute")) }
}

/** The nightly build runs from 04:30 Los Angeles time (the job wakes every 15 minutes and retries until 04:59). */
export const BUILD_HOUR = 4
export const BUILD_MINUTE = 30

/** True from 04:30 to 04:59 America/Los_Angeles. */
export function isBuildWindow(now: number, timeZone: string = BUSINESS_TZ): boolean {
  const c = businessClock(now, timeZone)
  return c.hour === BUILD_HOUR && c.minute >= BUILD_MINUTE
}
