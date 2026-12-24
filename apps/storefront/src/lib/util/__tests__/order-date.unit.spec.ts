import { formatOrderDate, formatOrderDateTime } from "../order-date"

describe("formatOrderDate", () => {
  it("formats like the rest of the site", () => {
    expect(formatOrderDate("2026-12-02T20:00:00.000Z")).toBe("Dec 2, 2026")
  })

  it("uses the store's day (Los Angeles), not UTC or the server's zone", () => {
    // 05:30 UTC on Dec 3 is still the evening of Dec 2 in Los Angeles.
    expect(formatOrderDate("2026-12-03T05:30:00.000Z")).toBe("Dec 2, 2026")
  })

  it("accepts a Date and shows nothing for a missing or broken value", () => {
    expect(formatOrderDate(new Date("2026-07-04T19:00:00Z"))).toBe("Jul 4, 2026")
    expect(formatOrderDate(undefined)).toBe("")
    expect(formatOrderDate("not a date")).toBe("")
  })
})

describe("formatOrderDateTime", () => {
  it("formats date and time on the Los Angeles clock, the same on server and browser", () => {
    expect(formatOrderDateTime("2026-12-03T05:30:00.000Z")).toBe("Dec 2, 2026, 9:30 PM")
    expect(formatOrderDateTime("2026-07-04T19:05:00Z")).toBe("Jul 4, 2026, 12:05 PM")
    expect(formatOrderDateTime(null)).toBe("")
  })
})
