// Dates read the way the rest of the site writes them ("Dec 2, 2026") and on the store's clock (America/Los_Angeles), never the
// server's or the browser's: an evening order must not show tomorrow's date because the server runs in UTC. Date and time are
// written apart and joined here. In one go Safari writes "Dec 2, 2026 at 9:30 PM" and the server "Dec 2, 2026, 9:30 PM", and
// where the browser's words differ from the server's React draws the whole page again (error 418).

const onStoreClock = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", ...options })

const day = onStoreClock({ month: "short", day: "numeric", year: "numeric" })
const weekday = onStoreClock({ weekday: "short", month: "short", day: "numeric" })
const time = onStoreClock({ hour: "numeric", minute: "2-digit" })
const timeAndZone = onStoreClock({ hour: "numeric", minute: "2-digit", timeZoneName: "short" })
const plainDay = onStoreClock({ timeZone: "UTC", month: "short", day: "numeric", year: "numeric" })

type Moment = string | Date | null | undefined

const write = (value: Moment, ...parts: Intl.DateTimeFormat[]): string => {
  if (!value) return ""
  const t = value instanceof Date ? value.getTime() : Date.parse(value)
  return Number.isFinite(t) ? parts.map((part) => part.format(t)).join(", ") : ""
}

/** "Dec 2, 2026" */
export const formatOrderDate = (value: Moment): string => write(value, day)

/** "Dec 2, 2026, 9:30 PM" */
export const formatOrderDateTime = (value: Moment): string => write(value, day, time)

/** "Wed, Dec 2, 9:30 PM PST", with the zone: a customer elsewhere must not read it on their own clock. */
export const formatDeadline = (value: Moment): string => write(value, weekday, timeAndZone)

/** "Dec 2, 2026" for a day without a time (a lab test, a payout). Those are stored as midnight UTC. */
export const formatDay = (value: Moment): string => write(value, plainDay)
