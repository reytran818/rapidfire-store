import fs from "node:fs"
import path from "node:path"
import { formatPayBy } from "@modules/checkout/components/cashapp-payment/utils"
import { formatDay, formatOrderDate, formatOrderDateTime } from "../order-date"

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

describe("formatPayBy", () => {
  // The server wrote it on its own clock and the browser on the customer's: the time jumped and the page was drawn twice.
  it("names the store's time, wherever server and customer are", () => {
    expect(formatPayBy("2026-12-27T04:48:00.000Z")).toBe("Sat, Dec 26, 8:48 PM PST")
    expect(formatPayBy("2026-07-04T19:05:00Z")).toBe("Sat, Jul 4, 12:05 PM PDT")
    expect(formatPayBy(null)).toBeNull()
    expect(formatPayBy("not a date")).toBeNull()
  })
})

describe("formatDay", () => {
  it("keeps the day of a lab test or a payout, which has no time", () => {
    expect(formatDay("2026-10-05T00:00:00.000Z")).toBe("Oct 5, 2026")
    expect(formatDay(null)).toBe("")
  })
})

// A date without a time zone, or date and time in one go, reads differently on the server and in the customer's browser.
it("no other place in the shop writes a date that depends on where it is written", () => {
  const src = path.join(__dirname, "../../..")
  const files = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) return entry.name === "__tests__" ? [] : files(file)
      return /\.tsx?$/.test(entry.name) ? [file] : []
    })
  const found = files(src)
    .flatMap((file) => {
      const code = fs.readFileSync(file, "utf8")
      return Array.from(code.matchAll(/toLocale(?:Date|Time)String\(|DateTimeFormat\(|toLocaleString\("en-US", \{\s*(?:weekday|month|day|year|hour|date|time)/g))
        .filter((match) => {
          const call = code.slice(match.index, match.index + 260).split("})")[0]
          return !/timeZone:/.test(call) || (/hour|timeStyle/.test(call) && /day:|month:|dateStyle/.test(call))
        })
        .map(() => path.relative(src, file))
    })
  expect(found).toEqual([])
})
