import { decideCashAppReminder } from "../cashapp-reminder"

const H = 3_600_000
const PLACED = new Date("2026-10-10T12:00:00Z")
const at = (hours: number) => new Date(PLACED.getTime() + hours * H)

const base = {
  placedAt: PLACED,
  windowHours: 48,
  hoursBefore: 24,
  captured: false,
  paymentCanceled: false,
  orderStatus: "pending",
  reported: false,
  activeFulfillments: 0,
}

describe("Cash App payment reminder", () => {
  it("waits until 24 h before the auto-cancel (24 h after placing, with a 48 h window)", () => {
    const early = decideCashAppReminder({ ...base, now: at(23.9) })
    expect(early.action).toBe("wait")
    const due = decideCashAppReminder({ ...base, now: at(24) })
    expect(due).toEqual({ action: "send", cancelsAt: at(48) })
    expect(decideCashAppReminder({ ...base, now: at(47) })).toEqual({ action: "send", cancelsAt: at(48) })
  })

  it("does not remind once the cancel time has passed (the auto-cancel job owns that)", () => {
    expect(decideCashAppReminder({ ...base, now: at(48) })).toEqual({ action: "skip", reason: "past_due" })
  })

  it("never reminds a paid, cancelled, fulfilled or customer-reported order", () => {
    expect(decideCashAppReminder({ ...base, now: at(30), captured: true })).toEqual({ action: "skip", reason: "paid" })
    expect(decideCashAppReminder({ ...base, now: at(30), paymentCanceled: true })).toEqual({ action: "skip", reason: "payment_canceled" })
    expect(decideCashAppReminder({ ...base, now: at(30), orderStatus: "canceled" })).toEqual({ action: "skip", reason: "order_canceled" })
    expect(decideCashAppReminder({ ...base, now: at(30), reported: true })).toEqual({ action: "skip", reason: "reported" })
    expect(decideCashAppReminder({ ...base, now: at(30), activeFulfillments: 1 })).toEqual({ action: "skip", reason: "fulfilled" })
  })

  it("uses the halfway point when the window is shorter than the lead time", () => {
    const short = { ...base, windowHours: 10, hoursBefore: 24 }
    expect(decideCashAppReminder({ ...short, now: at(4.9) }).action).toBe("wait")
    expect(decideCashAppReminder({ ...short, now: at(5) }).action).toBe("send")
  })

  it("honours a different lead time", () => {
    expect(decideCashAppReminder({ ...base, hoursBefore: 6, now: at(41) }).action).toBe("wait")
    expect(decideCashAppReminder({ ...base, hoursBefore: 6, now: at(42) }).action).toBe("send")
  })
})

describe("the reminder uses the hours the order was told, not today's figure", () => {
  const { autoCancelHoursFor } = require("../../../modules/cashapp-payment/lib/hours")
  const config = { autoCancelHours: 12, autoCancelChange: { at: "2026-10-10T18:00:00.000Z", previous: 48 } }
  it("an order placed before the shortening keeps its 48 h window; one placed after gets 12 h", () => {
    const before = autoCancelHoursFor(config, PLACED)
    expect(before).toBe(48)
    // 30 h after placing: the 48 h order is due its reminder, and it is not past due, although today's figure is 12 h
    expect(decideCashAppReminder({ ...base, windowHours: before, now: at(30) })).toEqual({ action: "send", cancelsAt: at(48) })
    const after = autoCancelHoursFor(config, "2026-10-10T20:00:00Z")
    expect(after).toBe(12)
    expect(decideCashAppReminder({ ...base, placedAt: new Date("2026-10-10T20:00:00Z"), windowHours: after, now: new Date("2026-10-11T08:30:00Z") })).toMatchObject({ action: "skip", reason: "past_due" })
  })
})
