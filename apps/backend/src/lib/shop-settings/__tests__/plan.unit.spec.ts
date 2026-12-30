import { planSave } from "../plan"
import type { StoredRow } from "../snapshot"
import { noticeRecipients } from "../notice"

const row = (key: string, value: unknown, version = 1, previous: unknown = null, changed = new Date("2026-12-01T00:00:00Z")): StoredRow =>
  ({ key, value, previous, version, changed_at: changed.toISOString(), updated_by: null })
const rows = (...r: StoredRow[]) => new Map(r.map((x) => [x.key, x]))
const fallback = (key: string) => (key === "orders.cashapp_auto_cancel_hours" ? 48 : "")
const NOW = new Date("2026-12-10T00:00:00Z")

describe("planSave", () => {
  it("refuses unknown keys, keys of another group, duplicates and odd bodies", () => {
    expect(planSave("orders", { changes: [{ key: "orders.nope", value: 1, version: 0 }] }, rows(), fallback)).toMatchObject({ ok: false, status: 400 })
    expect(planSave("orders", { changes: [{ key: "business.contact_hours", value: "x", version: 0 }] }, rows(), fallback)).toMatchObject({ ok: false, status: 400 })
    expect(planSave("orders", { changes: [{ key: "orders.new_product_days", value: 5, version: 0 }, { key: "orders.new_product_days", value: 6, version: 0 }] }, rows(), fallback)).toMatchObject({ ok: false })
    expect(planSave("orders", { other: 1 }, rows(), fallback)).toMatchObject({ ok: false })
    expect(planSave("orders", [], rows(), fallback)).toMatchObject({ ok: false })
    expect(planSave("orders", {}, rows(), fallback)).toMatchObject({ ok: false })
  })

  it("saves nothing at all when one value is wrong", () => {
    const plan = planSave("orders", { changes: [{ key: "orders.new_product_days", value: 10, version: 0 }, { key: "orders.cashapp_max_open_unpaid", value: 1000, version: 0 }] }, rows(), fallback)
    expect(plan.ok).toBe(false)
  })

  it("answers 409 when the version is stale, naming the key", () => {
    const plan = planSave("orders", { changes: [{ key: "orders.new_product_days", value: 10, version: 1 }] }, rows(row("orders.new_product_days", 20, 2)), fallback)
    expect(plan).toMatchObject({ ok: false, status: 409, conflicts: ["orders.new_product_days"] })
    // A first save while someone else already created the row is also a conflict.
    expect(planSave("orders", { changes: [{ key: "orders.new_product_days", value: 10, version: 0 }] }, rows(row("orders.new_product_days", 20, 1)), fallback)).toMatchObject({ status: 409 })
  })

  it("plans a save with the version it read, and the dashboard always keeps the current order first", () => {
    const plan = planSave("dashboard", { changes: [{ key: "dashboard.blocks", value: ["credit", "buyAgain"], version: 0 }] }, rows(), fallback)
    expect(plan).toEqual({ ok: true, steps: [{ kind: "save", key: "dashboard.blocks", value: ["current", "credit", "buyAgain"], previous: "", expectedVersion: 0 }] })
  })

  it("keeps the longest recent Cash App value so waiting orders are not cancelled sooner than told", () => {
    // 48 -> 24 (previous 48 kept), then 24 -> 12 within a month: the history stays 48, not 24.
    const first = planSave("orders", { changes: [{ key: "orders.cashapp_auto_cancel_hours", value: 24, version: 0 }] }, rows(), fallback, NOW)
    expect(first).toMatchObject({ ok: true, steps: [{ previous: 48, value: 24 }] })
    const second = planSave("orders", { changes: [{ key: "orders.cashapp_auto_cancel_hours", value: 12, version: 1 }] }, rows(row("orders.cashapp_auto_cancel_hours", 24, 1, 48)), fallback, NOW)
    expect(second).toMatchObject({ ok: true, steps: [{ previous: 48, value: 12 }] })
    // An old change (over 31 days) no longer counts.
    const old = row("orders.cashapp_auto_cancel_hours", 24, 1, 72, new Date("2026-10-01T00:00:00Z"))
    expect(planSave("orders", { changes: [{ key: "orders.cashapp_auto_cancel_hours", value: 12, version: 1 }] }, rows(old), fallback, NOW)).toMatchObject({ steps: [{ previous: 24 }] })
  })

  it("a reset of the Cash App hours is a save of the server value (history kept); other resets delete the row", () => {
    const hours = planSave("orders", { resets: [{ key: "orders.cashapp_auto_cancel_hours", version: 1 }] }, rows(row("orders.cashapp_auto_cancel_hours", 24, 1, 48)), fallback, NOW)
    expect(hours).toMatchObject({ ok: true, steps: [{ kind: "save", value: 48, previous: 48 }] })
    const days = planSave("orders", { resets: [{ key: "orders.new_product_days", version: 3 }] }, rows(row("orders.new_product_days", 9, 3)), fallback)
    expect(days).toEqual({ ok: true, steps: [{ kind: "reset", key: "orders.new_product_days", expectedVersion: 3 }] })
    expect(planSave("orders", { resets: [{ key: "orders.new_product_days", version: 0 }] }, rows(), fallback)).toMatchObject({ ok: false })
  })
})

describe("alert list notice", () => {
  it("also goes to the old security list", () => {
    const r = noticeRecipients({ key: "alerts.low_stock", oldList: ["old@example.com"], newList: ["new@example.com"], oldSecurity: ["sec1@example.com"], newSecurity: ["sec1@example.com"] })
    expect(r).toEqual(["sec1@example.com"])
    const s = noticeRecipients({ key: "alerts.security", oldList: ["a@example.com"], newList: ["b@example.com"], oldSecurity: ["a@example.com"], newSecurity: ["b@example.com"] })
    expect(s.sort()).toEqual(["a@example.com", "b@example.com"])
  })
})
