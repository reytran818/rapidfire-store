import { activity, howItWorks, offerLine, plural, sortEvents, steps } from "../copy"

const terms = { sender: 1000, friend: 1000, minimum: 5000, hold: 14, window: 30, monthly: 10, lifetime: 50 }

describe("offer line", () => {
  it("leads with the amounts from the saved terms", () => {
    expect(offerLine(terms)).toBe("Give $10, get $10")
    expect(offerLine({ ...terms, sender: 1550, friend: 250 })).toBe("Give $2.50, get $15.50")
  })
  it("never promises the friend anything when the friend reward is zero", () => {
    expect(offerLine({ ...terms, friend: 0 })).toBe("Get $10 when a friend orders")
  })
})

describe("steps", () => {
  it("has at most three short steps built from the terms", () => {
    const list = steps(terms)
    expect(list.length).toBeLessThanOrEqual(3)
    expect(list.join(" ")).toContain("$50")
    expect(list.join(" ")).toContain("14 days")
    expect(list.every(s => s.length < 110)).toBe(true)
  })
  it("leaves out the waiting time when there is none and uses the singular", () => {
    expect(steps({ ...terms, hold: 0 }).join(" ")).not.toMatch(/hold|wait/i)
    expect(steps({ ...terms, hold: 1 }).join(" ")).toContain("1 day")
  })
  it("never types a number that is not in the terms", () => {
    const other = { ...terms, minimum: 7700, hold: 9, window: 21, sender: 2500, friend: 300 }
    const text = [offerLine(other), ...steps(other), ...howItWorks(other)].join(" ")
    for (const n of ["$77", "9 days", "21 days", "$25", "$3"]) expect(text).toContain(n)
    expect(text).not.toContain("$50")
    expect(text).not.toContain("14 days")
  })
})

describe("how it works", () => {
  it("keeps every condition: 21+, new accounts, first order only, limits, reversals", () => {
    const text = howItWorks(terms).join(" ")
    for (const word of ["21", "first order", "10 friends", "50", "refund", "self", "affiliate"]) {
      expect(text.toLowerCase()).toContain(word.toLowerCase())
    }
  })
})

describe("activity", () => {
  it("says the step without naming anyone or an order", () => {
    const states = ["joined", "ordered", "pending", "earned"] as const
    for (const state of states) {
      const row = activity({ state, date: "2026-12-01T10:00:00Z", points: 1000 })
      expect(row.title.length).toBeGreaterThan(5)
      expect(`${row.title} ${row.detail}`).not.toMatch(/@|#\d|\$\d{2,}/)
    }
    expect(activity({ state: "pending", date: "2026-12-01T20:00:00Z", release: "2026-12-14T20:00:00Z", points: 1000 }).detail).toMatch(/Dec 14, 2026/)
  })
})

describe("sortEvents", () => {
  it("orders by date, newest first, without changing the input", () => {
    const input = [
      { state: "joined", date: "2026-12-01T00:00:00Z", points: 0 },
      { state: "earned", date: "2026-12-20T00:00:00Z", points: 1 },
      { state: "ordered", date: "2026-12-10T00:00:00Z", points: 0 },
    ] as const
    const copy = [...input]
    expect(sortEvents(input).map(e => e.state)).toEqual(["earned", "ordered", "joined"])
    expect([...input]).toEqual(copy)
  })
})

describe("plural", () => {
  it("is singular only for exactly one, for every counted word", () => {
    expect(plural(1, "friend")).toBe("1 friend")
    expect(plural(0, "point")).toBe("0 points")
    expect(plural(1000, "point")).toBe("1,000 points")
    expect(plural(2, "order")).toBe("2 orders")
  })
  it("never says 1 friends or 1 days in the text", () => {
    const text = howItWorks({ ...terms, monthly: 1, lifetime: 1, hold: 1, window: 1 }).join(" ")
    expect(text).toContain("1 friend in 30 days and 1 friend in total")
    expect(text).not.toMatch(/\b1 (friends|days)\b/)
  })
})

describe("taken back, dates and old terms", () => {
  it("says the date of a taken back row is the day it was earned, without amount, reason or friend", () => {
    const back = activity({ state: "reversed", date: "2026-12-09T12:00:00Z", points: 0 })
    expect(back.title).toBe("Points taken back")
    expect(back.detail).toBe("Earned on Dec 9, 2026, later taken back.")
    expect(back.detail).not.toMatch(/\$|point|friend|order|refund/i)
  })
  it("shows no date, never Invalid Date, when one is missing or unreadable", () => {
    for (const date of [null, "", "not a date"]) {
      for (const state of ["joined", "ordered", "pending", "earned", "reversed"] as const) {
        const row = activity({ state, date, release: date, points: 0 })
        expect(`${row.title} ${row.detail}`).not.toMatch(/Invalid|NaN|undefined|null/)
      }
    }
  })
  it("sorts by when each step happened, with a held reward's release date as detail only", () => {
    const events = [
      { state: "pending", date: "2026-12-05T00:00:00Z", release: "2027-01-01T20:00:00Z", points: 5 },
      { state: "earned", date: "2026-12-20T00:00:00Z", points: 5 },
      { state: "joined", date: null, points: 0 },
    ] as const
    expect(sortEvents(events).map(e => e.state)).toEqual(["earned", "pending", "joined"])
    expect(activity(events[0]).detail).toMatch(/Jan 1, 2027/)
  })
  it("states that today's terms are for new invitations", () => {
    expect(howItWorks(terms).join(" ")).toMatch(/new invitations/i)
  })
})
