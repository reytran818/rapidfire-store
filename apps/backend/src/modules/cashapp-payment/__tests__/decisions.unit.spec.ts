import {
  decideAutoCancel,
  decideCancel,
  decideCapture,
  normalizeReportedName,
  normalizeTxnId,
} from "../lib/decisions"

const H = 60 * 60 * 1000
const placedAt = new Date("2026-10-01T12:00:00Z")
const at = (hours: number) => new Date(placedAt.getTime() + hours * H)

describe("capture decision (idempotency)", () => {
  it("captures an open Cash App payment", () => {
    expect(decideCapture({ payment: {}, isCashApp: true, orderStatus: "pending" })).toEqual({
      action: "capture",
    })
  })

  it("is a no-op when the payment is already captured", () => {
    expect(
      decideCapture({ payment: { captured_at: new Date() }, isCashApp: true, orderStatus: "pending" })
    ).toEqual({ action: "noop", reason: "already_captured" })
  })

  it("allows bookkeeping repair if the order was canceled after capture", () => {
    expect(
      decideCapture({ payment: { captured_at: "2026-10-01" }, isCashApp: true, orderStatus: "canceled" })
    ).toEqual({ action: "noop", reason: "already_captured", bookkeeping_only: true })
  })

  it("refuses a captured retry if the payment was canceled later", () => {
    expect(decideCapture({
      payment: { captured_at: "2026-10-01", canceled_at: "2026-10-02" },
      isCashApp: true,
      orderStatus: "pending",
    })).toEqual({ action: "refuse", reason: "canceled" })
  })

  it("refuses canceled payments, canceled orders and other providers", () => {
    expect(decideCapture({ payment: { canceled_at: new Date() }, isCashApp: true })).toMatchObject({
      action: "refuse",
      reason: "canceled",
    })
    expect(decideCapture({ payment: {}, isCashApp: true, orderStatus: "canceled" })).toMatchObject({
      action: "refuse",
      reason: "order_canceled",
    })
    expect(decideCapture({ payment: {}, isCashApp: false })).toMatchObject({
      action: "refuse",
      reason: "not_cashapp",
    })
  })
})

describe("cancel decision", () => {
  it("cancels unpaid orders without fulfillments", () => {
    expect(decideCancel({ payment: {}, isCashApp: true, orderStatus: "pending", activeFulfillments: 0 })).toEqual({
      action: "cancel",
    })
  })

  it("never cancels a captured payment as unpaid", () => {
    expect(
      decideCancel({ payment: { captured_at: new Date() }, isCashApp: true, activeFulfillments: 0 })
    ).toMatchObject({ action: "refuse", reason: "captured" })
  })

  it("M1: refuses a payment with any capture row, partial captures included", () => {
    expect(
      decideCancel({ payment: { capture_count: 1 }, isCashApp: true, orderStatus: "pending", activeFulfillments: 0 })
    ).toEqual({ action: "refuse", reason: "has_capture" })
  })

  it("M2: cancels an open order whose Cash App payment is already canceled", () => {
    expect(
      decideCancel({ payment: { canceled_at: new Date() }, isCashApp: true, orderStatus: "pending", activeFulfillments: 0 })
    ).toEqual({ action: "cancel" })
  })

  it("refuses with a fulfillment and is a no-op when already canceled", () => {
    expect(decideCancel({ payment: {}, isCashApp: true, activeFulfillments: 1 })).toMatchObject({
      action: "refuse",
      reason: "has_fulfillment",
    })
    expect(
      decideCancel({ payment: {}, isCashApp: true, orderStatus: "canceled", activeFulfillments: 0 })
    ).toMatchObject({ action: "noop" })
  })
})

describe("auto-cancel window", () => {
  const base = {
    placedAt,
    windowHours: 48,
    reportedGraceHours: 24,
    payment: {},
    orderStatus: "pending",
    activeFulfillments: 0,
  }

  it("waits until the window has passed", () => {
    expect(decideAutoCancel({ ...base, now: at(47.99) }).action).toBe("wait")
    expect(decideAutoCancel({ ...base, now: at(1) })).toEqual({ action: "wait", due_at: at(48) })
  })

  it("cancels at and after the window", () => {
    expect(decideAutoCancel({ ...base, now: at(48) })).toEqual({ action: "cancel", reason: "unpaid", due_at: at(48) })
    expect(decideAutoCancel({ ...base, now: at(500) }).action).toBe("cancel")
  })

  it("respects a configured window", () => {
    expect(decideAutoCancel({ ...base, windowHours: 2, now: at(1.5) }).action).toBe("wait")
    expect(decideAutoCancel({ ...base, windowHours: 2, now: at(2) }).action).toBe("cancel")
  })

  it("gives a customer who reported paying extra time", () => {
    const reported = { ...base, reportedAt: at(10) }
    expect(decideAutoCancel({ ...reported, now: at(50) })).toEqual({
      action: "wait_reported",
      due_at: at(72),
    })
    expect(decideAutoCancel({ ...reported, now: at(72) }).action).toBe("cancel")
  })

  it("never cancels paid or already canceled orders", () => {
    expect(decideAutoCancel({ ...base, now: at(100), payment: { captured_at: at(5) } })).toEqual({
      action: "skip",
      reason: "captured",
    })
    expect(decideAutoCancel({ ...base, now: at(100), orderStatus: "canceled" }).action).toBe("skip")
    expect(
      decideAutoCancel({ ...base, now: at(100), orderStatus: "canceled", payment: { canceled_at: at(5) } }).action
    ).toBe("skip")
  })

  it("M2: cancels an open order whose payment is already canceled at once, inside the window", () => {
    expect(decideAutoCancel({ ...base, now: at(1), payment: { canceled_at: at(0.5) } })).toEqual({
      action: "cancel",
      reason: "payment_canceled",
      due_at: at(1),
    })
  })

  it("M1: never cancels a payment with a capture row (partial capture): staff action instead", () => {
    const partial = { ...base, payment: { capture_count: 1 } }
    expect(decideAutoCancel({ ...partial, now: at(1) }).action).toBe("wait")
    expect(decideAutoCancel({ ...partial, now: at(60) })).toMatchObject({ action: "needs_staff", reason: "has_capture" })
    expect(
      decideAutoCancel({ ...base, now: at(1), payment: { canceled_at: at(0.5), capture_count: 2 } })
    ).toMatchObject({ action: "needs_staff", reason: "has_capture" })
  })

  it("flags overdue orders with a fulfillment for staff instead of canceling", () => {
    expect(decideAutoCancel({ ...base, now: at(60), activeFulfillments: 1 })).toMatchObject({
      action: "needs_staff",
    })
  })
})

describe("M3: Cash App txn id normalisation", () => {
  it("trims, strips a leading # and upper-cases", () => {
    expect(normalizeTxnId("  #d1234abcd ")).toBe("D1234ABCD")
    expect(normalizeTxnId("D1234ABCD")).toBe("D1234ABCD")
    expect(normalizeTxnId("##x-1_y")).toBe("X-1_Y")
  })

  it("gives null for nothing", () => {
    expect(normalizeTxnId("")).toBeNull()
    expect(normalizeTxnId(" # ")).toBeNull()
    expect(normalizeTxnId(undefined)).toBeNull()
    expect(normalizeTxnId(42)).toBeNull()
  })
})

describe("customer-reported name", () => {
  it("accepts names and cashtags, trimmed", () => {
    expect(normalizeReportedName("  $JaneDoe ")).toBe("$JaneDoe")
    expect(normalizeReportedName("Jane   Doe")).toBe("Jane Doe")
  })

  it("rejects empty, huge or non-string input", () => {
    expect(normalizeReportedName("")).toBeUndefined()
    expect(normalizeReportedName("x")).toBeUndefined()
    expect(normalizeReportedName("a".repeat(61))).toBeUndefined()
    expect(normalizeReportedName(42)).toBeUndefined()
    expect(normalizeReportedName("\u0000\u0001")).toBeUndefined()
  })
})
