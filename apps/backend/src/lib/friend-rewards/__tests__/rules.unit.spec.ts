import { conflict, eligibleItems, settingsSchema, suggestions, decision, publicEvent } from "../rules"

const contact = { id: "one", email: "a.b+tag@example.com", phone: "1".repeat(10), addresses: [{ address_1: "1 Example Street", postal_code: "00000" }] }
const other = { id: "two", email: "c@example.com", addresses: [] }
const paid = { active: true, affiliate: false, canceled: false, eligible: true, paidAt: new Date(1000), remaining: 5000, conflict: null, monthly: 0, total: 0 }

describe("friend rewards", () => {
  it("defaults off, allows a zero friend award and rejects unsafe settings", () => {
    expect(suggestions.enabled).toBe(false)
    expect(settingsSchema.parse({ ...suggestions, friend: 0 }).friend).toBe(0)
    for (const key of ["sender", "friend", "minimum", "hold", "monthly", "lifetime", "window"]) {
      for (const value of [-1, 1.5, 100000000]) {
        expect(settingsSchema.safeParse({ ...suggestions, [key]: value }).success).toBe(false)
      }
    }
  })
  it("compares accounts, aliases, phones and delivery history without matching empty fields", () => {
    expect(conflict(contact, other)).toBeNull()
    expect(conflict(contact, contact)).toBe("same_account")
    expect(conflict(contact, { ...other, email: "AB@example.com" })).toBe("same_email")
    expect(conflict(contact, { ...other, addresses: [{ phone: "+1 " + "1".repeat(10) }] })).toBe("same_phone")
    expect(conflict(contact, { ...other, addresses: [{ address_1: "1 example st.", postal_code: "00000-1234" }] })).toBe("same_address")
  })
  it("never promotes an unpaid order or an order in a hold", () => {
    expect(decision({ ...paid, paidAt: null }, suggestions, 2000).state).toBe("ordered")
    expect(decision(paid, suggestions, 2000).state).toBe("pending")
    expect(decision(paid, suggestions, 1000 + 14 * 86400000).state).toBe("earned")
  })
  it.each([
    [{ active: false }, "inactive"], [{ affiliate: true }, "affiliate"], [{ eligible: false }, "ineligible"],
    [{ canceled: true }, "canceled"], [{ conflict: "same_phone" }, "same_phone"],
    [{ remaining: 4999 }, "below_minimum"], [{ monthly: 10 }, "monthly_limit"],
    [{ total: suggestions.lifetime }, "lifetime_limit"],
  ] as const)("refuses %j before release", (change, reason) => {
    expect(decision({ ...paid, ...change }, suggestions, 2e9)).toMatchObject({ state: "refused", reason })
  })
  it("keeps the exact threshold after discounts, credit and partial item loss, reverses full refunds and returns", () => {
    const money = { itemSubtotalCents: 6500, discountSubtotalCents: 500, capturedCents: 5500, shippingCents: 0, taxCents: 0, returns: [], refunds: [], allItemsReturned: false }
    const refund = (n: number) => ({ id: "r", amountCents: n, allocation: { items_cents: n, shipping_cents: 0, tax_cents: 0, return_links: [] } })
    expect(eligibleItems({ ...money, refunds: [refund(500)] }, 500)).toBe(5000)
    expect(eligibleItems({ ...money, refunds: [refund(501)] }, 500)).toBe(4999)
    expect(eligibleItems({ ...money, refunds: [refund(5500)] }, 500)).toBe(0)
    expect(eligibleItems({ ...money, allItemsReturned: true }, 500)).toBe(0)
  })
  it("projects only state, its own date, the release date and points", () => {
    const row = { state: "pending", reason: "secret", order_id: "private", sender_id: "private", joined_at: new Date("2026-12-01"), ordered_at: new Date("2026-12-02"), release_at: new Date("2027-01-01"), amount: 1000 }
    expect(publicEvent(row)).toEqual({ state: "pending", date: row.ordered_at, release: row.release_at, points: 1000 })
  })
  it("shows a taken back invitation with the day it was earned, no points and nothing else", () => {
    const row = { reason: "secret", joined_at: new Date("2026-12-01"), ordered_at: new Date("2026-12-02"), earned_at: new Date("2026-12-20"), amount: 1000 }
    expect(publicEvent({ ...row, state: "reversed" })).toEqual({ state: "reversed", date: row.earned_at, release: null, points: 0 })
  })
  it("never leaves a pending row without its own date or a date in the future for its step", () => {
    const event = publicEvent({ state: "pending", joined_at: new Date("2026-12-01"), release_at: new Date("2099-01-01"), amount: 5 })
    expect(event.date).toEqual(new Date("2026-12-01"))
  })
})

it.each([
  ["1 Example Court", "1 Example Ct."],
  ["1 Example Ct Suite 15", "1 Example Ct Ste. 34"],
  ["1 Example Parkway Unit 2", "1 Example Pkwy #5"],
])("matches the same building for %s and %s", (a, b) => {
  const at = (id: string, address_1: string, postal_code = "00000") => ({ id, addresses: [{ address_1, postal_code }] })
  expect(conflict(at("a", a), at("b", b))).toBe("same_address")
  expect(conflict(at("a", a), at("b", b, "00001"))).toBeNull()
})
