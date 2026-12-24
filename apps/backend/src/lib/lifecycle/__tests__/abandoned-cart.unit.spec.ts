import {
  anyItemUnavailable,
  type CartCandidate,
  decideRecovery,
  decideReminder,
  RECOVERY_WINDOW_DAYS,
  type ReminderSettings,
} from "../abandoned-cart"

const H = 3_600_000
const NOW = Date.parse("2026-10-11T12:00:00Z")
const ago = (hours: number) => new Date(NOW - hours * H).toISOString()

const settings = (over: Partial<ReminderSettings> = {}): ReminderSettings => ({
  enabled: true,
  enabledAt: ago(24 * 10),
  firstDelayHours: 24,
  secondDelayHours: 72,
  ...over,
})

const cart = (over: Partial<CartCandidate> = {}): CartCandidate => ({
  id: "cart_1",
  email: "buyer@example.test",
  customer_id: null,
  created_at: ago(30),
  updated_at: ago(25),
  completed_at: null,
  items: [{ variant_id: "variant_1", title: "Example", quantity: 1 }],
  locked: false,
  ageVerified: true,
  ...over,
})

const decide = (over: Partial<Parameters<typeof decideReminder>[0]> = {}) =>
  decideReminder({
    cart: cart(),
    state: null,
    settings: settings(),
    now: NOW,
    latestOrderAt: null,
    unavailable: false,
    ...over,
  })

describe("abandoned cart timing", () => {
  it("waits before 24 h, sends the first reminder at 24 h", () => {
    expect(decide({ cart: cart({ updated_at: ago(23.9) }) })).toEqual({ action: "wait", reason: "not_due" })
    expect(decide({ cart: cart({ updated_at: ago(24) }) })).toEqual({ action: "send", step: 1 })
    expect(decide({ cart: cart({ updated_at: ago(40) }) })).toEqual({ action: "send", step: 1 })
  })

  it("never sends late: more than 48 h past the due time is skipped (no backlog mail)", () => {
    expect(decide({ cart: cart({ updated_at: ago(24 + 48.1) }) })).toEqual({ action: "skip", reason: "too_late" })
  })

  it("sends the second reminder at 72 h idle, and only after the first", () => {
    const state = { status: "active" as const, reminders_sent: 1, last_reminder_at: ago(47) }
    expect(decide({ cart: cart({ updated_at: ago(71) }), state })).toEqual({ action: "wait", reason: "not_due" })
    expect(decide({ cart: cart({ updated_at: ago(72) }), state })).toEqual({ action: "send", step: 2 })
    // a cart that jumped straight to 72 h with no first reminder gets the first one, not both
    expect(decide({ cart: cart({ updated_at: ago(73) }), state: null })).toEqual({ action: "skip", reason: "too_late" })
  })

  it("keeps at least 12 h between the two reminders", () => {
    const state = { status: "active" as const, reminders_sent: 1, last_reminder_at: ago(5) }
    expect(decide({ cart: cart({ updated_at: ago(72) }), state })).toEqual({ action: "wait", reason: "not_due" })
  })

  it("sends at most 2 reminders per cart", () => {
    const state = { status: "active" as const, reminders_sent: 2, last_reminder_at: ago(30) }
    expect(decide({ cart: cart({ updated_at: ago(100) }), state })).toEqual({ action: "stop", reason: "max_reminders" })
  })

  it("honours custom delays from settings", () => {
    const s = settings({ firstDelayHours: 6, secondDelayHours: 30 })
    expect(decide({ settings: s, cart: cart({ updated_at: ago(6) }) })).toEqual({ action: "send", step: 1 })
    expect(decide({ settings: s, cart: cart({ updated_at: ago(5) }) }).action).toBe("wait")
  })
})

describe("abandoned cart exclusions", () => {
  it("does nothing while the feature is off (the default)", () => {
    expect(decide({ settings: settings({ enabled: false }) })).toEqual({ action: "skip", reason: "disabled" })
  })

  it("never reminds carts last touched before the feature was switched on", () => {
    expect(decide({ settings: settings({ enabledAt: ago(10) }), cart: cart({ updated_at: ago(30) }) })).toEqual({
      action: "skip",
      reason: "before_enabled",
    })
  })

  it("needs a valid email and at least one item", () => {
    expect(decide({ cart: cart({ email: null }) })).toEqual({ action: "skip", reason: "no_email" })
    expect(decide({ cart: cart({ email: "nope" }) })).toEqual({ action: "skip", reason: "no_email" })
    expect(decide({ cart: cart({ items: [] }) })).toEqual({ action: "skip", reason: "empty" })
    expect(decide({ cart: cart({ items: [{ variant_id: "v", quantity: 0 }] }) })).toEqual({ action: "skip", reason: "empty" })
  })

  it("stops when the cart was completed or the customer ordered since the cart was made", () => {
    expect(decide({ cart: cart({ completed_at: ago(1) }) })).toEqual({ action: "stop", reason: "completed" })
    expect(decide({ latestOrderAt: ago(2) })).toEqual({ action: "stop", reason: "ordered" })
    // an older order, from before this cart, does not count
    expect(decide({ latestOrderAt: ago(300) }).action).toBe("send")
  })

  it("never reminds a cart without a valid signed 21+ record", () => {
    expect(decide({ cart: cart({ ageVerified: false }) })).toEqual({ action: "skip", reason: "no_age_record" })
  })

  it("skips a crypto-locked cart", () => {
    expect(decide({ cart: cart({ locked: true }) })).toEqual({ action: "skip", reason: "crypto_locked" })
  })

  it("skips when an item is unavailable", () => {
    expect(decide({ unavailable: true })).toEqual({ action: "skip", reason: "unavailable" })
  })

  it("does not touch a recovered or stopped cart, or one that failed to send 3 times", () => {
    expect(decide({ state: { status: "recovered", reminders_sent: 1 } })).toEqual({ action: "stop", reason: "closed" })
    expect(decide({ state: { status: "stopped", reminders_sent: 1 } })).toEqual({ action: "stop", reason: "closed" })
    expect(decide({ state: { status: "active", reminders_sent: 0, send_failures: 3 } })).toEqual({
      action: "stop",
      reason: "send_failed",
    })
    expect(decide({ state: { status: "active", reminders_sent: 0, send_failures: 2 } }).action).toBe("send")
  })
})

describe("item availability", () => {
  const items = [{ variant_id: "v1", quantity: 2 }]
  it("is unavailable when the product is unknown, unpublished, or managed stock is below the quantity", () => {
    expect(anyItemUnavailable(items, new Map())).toBe(true)
    expect(anyItemUnavailable(items, new Map([["v1", { published: false }]]))).toBe(true)
    expect(anyItemUnavailable(items, new Map([["v1", { published: true, manage_inventory: true, available: 1 }]]))).toBe(true)
    expect(anyItemUnavailable(items, new Map([["v1", { published: true, manage_inventory: true, available: 2 }]]))).toBe(false)
  })
  it("ignores stock for unmanaged and backorderable variants", () => {
    expect(anyItemUnavailable(items, new Map([["v1", { published: true, manage_inventory: false }]]))).toBe(false)
    expect(
      anyItemUnavailable(items, new Map([["v1", { published: true, manage_inventory: true, allow_backorder: true, available: 0 }]]))
    ).toBe(false)
  })
})


describe("decideRecovery: paid and not canceled", () => {
  const placed = (daysAgo: number) => new Date(NOW - daysAgo * 24 * H).toISOString()
  it("a paid order is a recovery", () => {
    expect(decideRecovery({ status: "pending", created_at: placed(1), paid: true }, NOW)).toBe("recovered")
  })
  it("a canceled order never is, paid or not", () => {
    expect(decideRecovery({ status: "canceled", created_at: placed(1), paid: true }, NOW)).toBe("canceled")
    expect(decideRecovery({ status: "canceled", created_at: placed(1), paid: false }, NOW)).toBe("canceled")
  })
  it("an unpaid order is waited for, then given up on after the window", () => {
    expect(decideRecovery({ status: "pending", created_at: placed(1), paid: false }, NOW)).toBe("waiting")
    expect(decideRecovery({ status: "pending", created_at: placed(RECOVERY_WINDOW_DAYS - 1), paid: false }, NOW)).toBe("waiting")
    expect(decideRecovery({ status: "pending", created_at: placed(RECOVERY_WINDOW_DAYS + 1), paid: false }, NOW)).toBe("expired")
  })
  it("an unpaid order with an unreadable date keeps waiting rather than guessing", () => {
    expect(decideRecovery({ status: "pending", created_at: null, paid: false }, NOW)).toBe("waiting")
  })
})
