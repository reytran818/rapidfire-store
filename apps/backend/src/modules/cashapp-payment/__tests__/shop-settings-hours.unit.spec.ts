// Cancellation is injected below. Keep the workflow engine out of this unit suite.
jest.mock("../workflows/cancel-unpaid-cashapp-order", () => ({ cancelUnpaidCashAppOrderWorkflow: jest.fn() }))
import { runCashAppAutoCancel } from "../lib/auto-cancel"
import { autoCancelHoursFor, hoursFor, loadCashAppConfig } from "../lib/config"
import { dueAt } from "../lib/views"
import { clearSnapshot, setSnapshot } from "../../../lib/shop-settings/snapshot"

const CHANGE_AT = "2026-12-10T12:00:00.000Z"
const row = (key: string, value: number, previous: number | null) =>
  ({ key, value, previous, version: 2, changed_at: CHANGE_AT, updated_by: null })

beforeEach(() => clearSnapshot())

describe("Cash App hours changed in Shop settings", () => {
  it("changes nothing when no row is stored: the server value or the default answers", () => {
    const c = loadCashAppConfig(process.env)
    expect(c.autoCancelChange).toBeUndefined()
    expect(c.reportedGraceChange).toBeUndefined()
    expect(loadCashAppConfig({}).autoCancelHours).toBe(48)
    expect(loadCashAppConfig({}).reportedGraceHours).toBe(24)
    expect(loadCashAppConfig({}).maxOpenUnpaid).toBe(2)
    expect(loadCashAppConfig({ CASHAPP_AUTO_CANCEL_HOURS: "72" }).autoCancelHours).toBe(72)
  })

  it("a shorter value never cancels an order that was already waiting sooner than it was told", () => {
    expect(hoursFor(24, { at: CHANGE_AT, previous: 48 }, "2026-12-09T12:00:00Z")).toBe(48)
    expect(hoursFor(24, { at: CHANGE_AT, previous: 48 }, "2026-12-10T13:00:00Z")).toBe(24)
  })

  it("a longer value helps waiting orders too", () => {
    expect(hoursFor(72, { at: CHANGE_AT, previous: 48 }, "2026-12-09T12:00:00Z")).toBe(72)
  })

  it("the stored value applies through loadCashAppConfig and the due time follows the placement time", () => {
    setSnapshot([row("orders.cashapp_auto_cancel_hours", 24, 48), row("orders.cashapp_reported_grace_hours", 6, 24), row("orders.cashapp_max_open_unpaid", 0, 2)])
    const c = loadCashAppConfig(process.env)
    expect(c).toMatchObject({ autoCancelHours: 24, reportedGraceHours: 6, maxOpenUnpaid: 0 })
    expect(dueAt("2026-12-09T00:00:00Z", c, null)).toBe("2026-12-11T00:00:00.000Z")
    expect(dueAt("2026-12-09T00:00:00Z", c, "2026-12-09T05:00:00Z")).toBe("2026-12-12T00:00:00.000Z")
    expect(dueAt("2026-12-11T00:00:00Z", c, null)).toBe("2026-12-12T00:00:00.000Z")
    expect(dueAt("2026-12-11T00:00:00Z", c, "2026-12-11T01:00:00Z")).toBe("2026-12-12T06:00:00.000Z")
    expect(autoCancelHoursFor(c, "2026-12-09T00:00:00Z")).toBe(48)
  })

  it("an env a caller passes in is never overlaid", () => {
    setSnapshot([row("orders.cashapp_auto_cancel_hours", 24, 48)])
    expect(loadCashAppConfig({ CASHAPP_AUTO_CANCEL_HOURS: "72" }).autoCancelHours).toBe(72)
  })
})

describe("staff text uses the order's own hours", () => {
  it("the cancel reason names the time the order was told, not today's general figure", async () => {
    // Shortened to 24 h AFTER this order was placed (placed 60 h before the run, changed 40 h before it).
    const NOW = new Date("2026-12-12T12:00:00Z")
    const placed = new Date(NOW.getTime() - 60 * 3_600_000).toISOString()
    setSnapshot([{ key: "orders.cashapp_auto_cancel_hours", value: 24, previous: 48, version: 2, changed_at: new Date(NOW.getTime() - 40 * 3_600_000).toISOString(), updated_by: null }])
    const reasons: string[] = []
    const loaded = {
      payment: { id: "pay_1", provider_id: "pp_cashapp_default", amount_cents: 100, currency_code: "usd", captured_at: null, canceled_at: null, payment_collection_id: "pc_1", payment_session_id: "ps_1", reference: "RF-AAAA", captured_by: null, capture_count: 0 },
      order: { id: "order_1", display_id: 1, status: "pending", email: null, created_at: placed, active_fulfillments: 0 },
      record: null,
    }
    const deps = {
      load: async () => loaded as never,
      cancel: async (_id: string, reason: string) => { reasons.push(reason) },
      withLock: (async (_id: string, fn: () => Promise<unknown>) => fn()) as never,
      listOpen: async () => ["pay_1"],
      listCanceled: async () => [],
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    }
    const summary = await runCashAppAutoCancel({} as never, { now: NOW, deps })
    expect(summary.canceled).toHaveLength(1)
    expect(summary.window_hours).toBe(24) // the figure for new orders
    expect(reasons).toEqual(["Unpaid 48 h after the order was placed"])
  })
})
