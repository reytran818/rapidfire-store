import {
  attributionStillValid,
  clampClick,
  codeUsable,
  isSelfReferral,
  mergeAttribution,
  withinWindow,
} from "../lib/attribution"

const now = new Date("2026-10-11T12:00:00Z")
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000)

describe("attribution window", () => {
  it("accepts a click inside the window and refuses one outside it", () => {
    expect(withinWindow(daysAgo(29), now, 30)).toBe(true)
    expect(withinWindow(daysAgo(30), now, 30)).toBe(true)
    expect(withinWindow(daysAgo(31), now, 30)).toBe(false)
  })
  it("uses the configured window", () => {
    expect(withinWindow(daysAgo(10), now, 7)).toBe(false)
    expect(withinWindow(daysAgo(10), now, 14)).toBe(true)
  })
  it("refuses a click from the future and clamps small drift", () => {
    expect(withinWindow(new Date(now.getTime() + 3_600_000), now, 30)).toBe(false)
    expect(clampClick(new Date(now.getTime() + 1000), now)).toEqual(now)
  })
  it("an attribution stays valid until its last click leaves the window", () => {
    expect(attributionStillValid({ last_seen_at: daysAgo(20) }, now, 30)).toBe(true)
    expect(attributionStillValid({ last_seen_at: daysAgo(40) }, now, 30)).toBe(false)
  })
})

describe("last click wins", () => {
  const first = { code_key: "alpha", first_seen_at: daysAgo(10), last_seen_at: daysAgo(10) }

  it("inserts when the cart has no attribution", () => {
    const out = mergeAttribution({ existing: null, incomingKey: "alpha", clickedAt: daysAgo(2), now, windowDays: 30 })
    expect(out.action).toBe("insert")
  })

  it("a newer click on another code replaces the old one", () => {
    const out = mergeAttribution({ existing: first, incomingKey: "beta", clickedAt: daysAgo(1), now, windowDays: 30 })
    expect(out).toMatchObject({ action: "update", row: { code_key: "beta" } })
  })

  it("an older click never replaces a newer one (stale tab)", () => {
    const newer = { code_key: "beta", first_seen_at: daysAgo(1), last_seen_at: daysAgo(1) }
    const out = mergeAttribution({ existing: newer, incomingKey: "alpha", clickedAt: daysAgo(5), now, windowDays: 30 })
    expect(out).toMatchObject({ action: "keep", row: { code_key: "beta" } })
  })

  it("the same code keeps its first_seen_at and moves last_seen_at forward", () => {
    const out = mergeAttribution({ existing: first, incomingKey: "alpha", clickedAt: daysAgo(1), now, windowDays: 30 })
    expect(out.action).toBe("update")
    if (out.action === "update") {
      expect(out.row.first_seen_at).toEqual(first.first_seen_at)
      expect(out.row.last_seen_at).toEqual(daysAgo(1))
    }
  })

  it("the same click twice changes nothing", () => {
    const out = mergeAttribution({ existing: first, incomingKey: "alpha", clickedAt: first.last_seen_at, now, windowDays: 30 })
    expect(out.action).toBe("keep")
  })

  it("ignores a click outside the window", () => {
    const out = mergeAttribution({ existing: null, incomingKey: "alpha", clickedAt: daysAgo(45), now, windowDays: 30 })
    expect(out).toEqual({ action: "ignore", reason: "outside_window" })
  })
})

describe("which codes can earn", () => {
  it("only an active code of an active affiliate while the program is on", () => {
    expect(codeUsable({ active: true, affiliate_status: "active" })).toBe(true)
    expect(codeUsable({ active: false, affiliate_status: "active" })).toBe(false)
    for (const status of ["pending", "paused", "rejected", "missing"]) {
      expect(codeUsable({ active: true, affiliate_status: status })).toBe(false)
    }
    expect(codeUsable({ active: true, affiliate_status: "active", program_enabled: false })).toBe(false)
    expect(codeUsable(null)).toBe(false)
  })
})

describe("self-referral", () => {
  it("is refused for the same customer account", () => {
    expect(isSelfReferral({ orderCustomerId: "cus_1", affiliateCustomerId: "cus_1", orderEmail: "x@y.com" })).toBe(true)
  })
  it("is refused for the same normalised email as the contact address", () => {
    expect(isSelfReferral({ orderEmail: "B.O.B+deal@Gmail.com", affiliateEmail: "bob@gmail.com" })).toBe(true)
  })
  it("is refused for the linked account's email", () => {
    expect(isSelfReferral({ orderEmail: "me@shop.test", affiliateEmail: "other@x.test", affiliateCustomerEmail: "ME@shop.test" })).toBe(true)
  })
  it("allows a different buyer", () => {
    expect(
      isSelfReferral({ orderCustomerId: "cus_2", affiliateCustomerId: "cus_1", orderEmail: "a@x.test", affiliateEmail: "b@x.test" })
    ).toBe(false)
  })
  it("guests with no email are not matched", () => {
    expect(isSelfReferral({ orderEmail: null, affiliateEmail: "b@x.test" })).toBe(false)
  })
})
