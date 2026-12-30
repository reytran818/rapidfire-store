import type { FriendAccount, Offer } from "@lib/data/friends"

type Event = FriendAccount["events"][number]

// Every number the shopper reads comes from the saved terms. Nothing is typed here.
export const dollars = (points: number) => {
  // 100 points are one dollar, so points are cents.
  return "$" + (points % 100 ? (points / 100).toFixed(2) : String(points / 100))
}
export const count = (points: number) => points.toLocaleString("en-US")
// One helper for every counted word in the text.
export const plural = (n: number, one: string, many = one + "s") => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`
export const days = (n: number) => plural(n, "day")

// A missing or unreadable date gives no text at all, never "Invalid Date".
const dateOf = (value?: string | null) => {
  const time = value ? new Date(value) : null
  return time && !Number.isNaN(time.getTime())
    ? time.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Los_Angeles" })
    : ""
}
const on = (value: string | null | undefined, text: string) => {
  const date = dateOf(value)
  return date ? `On ${date}. ${text}`.trim() : text
}

export function offerLine(terms: Offer) {
  return terms.friend > 0
    ? `Give ${dollars(terms.friend)}, get ${dollars(terms.sender)}`
    : `Get ${dollars(terms.sender)} when a friend orders`
}

export function steps(terms: Offer) {
  return [
    "Share your link or code before your friend signs up.",
    `They join within ${days(terms.window)} and pay for a first order of ${dollars(terms.minimum)} or more.`,
    terms.hold
      ? `After ${days(terms.hold)} the store credit lands in ${terms.friend > 0 ? "both accounts" : "your account"}.`
      : `The store credit lands in ${terms.friend > 0 ? "both accounts" : "your account"} once it is paid.`,
  ]
}

export function howItWorks(terms: Offer) {
  return [
    "For adults 21 and over only. Share privately and tell people you can earn points. New accounts only: your friend must open your link or enter your code before they sign up, then join within " +
      `${days(terms.window)}. The first eligible invitation counts.`,
    `Only the first order counts, and it must be paid. It needs ${dollars(terms.minimum)} or more in items after discounts and store credit; shipping and tax do not count. ` +
      (terms.hold ? `For new invitations, points are held for ${days(terms.hold)} after payment. An earlier invitation keeps the terms it joined under.` : "For new invitations there is no waiting period after payment. An earlier invitation keeps the terms it joined under."),
    `No self-referrals, shared delivery addresses or affiliate orders. You can be rewarded for ${plural(terms.monthly, "friend")} in 30 days and ${plural(terms.lifetime, "friend")} in total.`,
    "We check eligibility before points are released. A cancellation, return or refund can take points back, even after you have used them. Each 100 points is $1 in store credit.",
  ]
}

export function activity(event: Event) {
  switch (event.state) {
    case "joined":
      return { title: "A friend joined", detail: on(event.date, "Waiting for their first order.") }
    case "ordered":
      return { title: "First order placed", detail: on(event.date, "Waiting for payment to be confirmed.") }
    case "pending": {
      const ready = dateOf(event.release)
      return { title: "Paid, points on hold", detail: ready ? `Ready on ${ready}.` : "Ready after the waiting period." }
    }
    case "reversed": {
      // The store keeps the day the points were earned, not the day they were taken back.
      const earned = dateOf(event.date)
      return { title: "Points taken back", detail: earned ? `Earned on ${earned}, later taken back.` : "Later taken back." }
    }
    default:
      return { title: "Points added", detail: on(event.date, "").trim() }
  }
}

// Newest step first. A row without a readable date goes last; the release date never decides the order.
export function sortEvents<T extends { date: string | null }>(events: readonly T[]) {
  const time = (event: T) => { const value = Date.parse(event.date ?? ""); return Number.isNaN(value) ? -Infinity : value }
  return [...events].sort((a, b) => time(b) - time(a))
}
