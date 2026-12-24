// Order dates read the way the rest of the site writes dates ("Dec 2, 2026") and on the store's calendar day
// (America/Los_Angeles), so an evening order never shows tomorrow's date because the server runs in UTC.

const orderDay = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  month: "short",
  day: "numeric",
  year: "numeric",
})

export const formatOrderDate = (value: string | Date | null | undefined): string => {
  if (!value) return ""
  const t = value instanceof Date ? value.getTime() : Date.parse(value)
  return Number.isFinite(t) ? orderDay.format(t) : ""
}

const orderMoment = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
})

/** "Dec 2, 2026, 9:30 PM" on the Los Angeles clock (never the server's or browser's own zone and locale). */
export const formatOrderDateTime = (value: string | Date | null | undefined): string => {
  if (!value) return ""
  const t = value instanceof Date ? value.getTime() : Date.parse(value)
  return Number.isFinite(t) ? orderMoment.format(t) : ""
}
