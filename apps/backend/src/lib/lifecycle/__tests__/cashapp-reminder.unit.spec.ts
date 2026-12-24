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
