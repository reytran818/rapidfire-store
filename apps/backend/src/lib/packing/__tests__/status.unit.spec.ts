import type { PackLine } from "../group"
import { droppedReason, methodProvider, splitPackLines, type PackOrderStatus } from "../status"

const line = (order_id: string): PackLine => ({
  order_id, order_number: order_id, product_id: "p", variant_id: "v", product_title: "T", variant_title: null, sku: null, category: null, brand: null, quantity: 1,
})
const st = (order_id: string, over: Partial<PackOrderStatus> = {}): PackOrderStatus => ({ order_id, status: "pending", imported: false, paid: true, provider_id: null, ...over })

describe("pack list status", () => {
  it("drops canceled, draft, archived and imported orders", () => {
    const m = new Map([
      ["canceled", st("canceled", { status: "canceled" })],
      ["draft", st("draft", { status: "draft" })],
      ["imported", st("imported", { imported: true })],
      ["ok", st("ok")],
    ])
    const r = splitPackLines(["canceled", "draft", "imported", "ok", "missing"].map(line), m)
    expect(r.shown.map((l) => l.order_id)).toEqual(["ok"])
    expect(r.dropped.map((d) => `${d.order_id}:${d.reason}`).sort()).toEqual(["canceled:canceled", "draft:draft", "imported:imported history", "missing:not found"])
  })

  it("keeps an unpaid order in the shown lines but out of the pick lines", () => {
    const m = new Map([["u", st("u", { paid: false })], ["p", st("p")]])
    const r = splitPackLines([line("u"), line("p")], m)
    expect(r.shown.map((l) => l.order_id)).toEqual(["u", "p"])
    expect(r.pick.map((l) => l.order_id)).toEqual(["p"])
    expect(r.unpaid_order_ids).toEqual(["u"])
  })

  it("droppedReason is null for a normal order", () => {
    expect(droppedReason(st("a"))).toBeNull()
  })

  it("the method is the newest non-canceled payment, else the newest", () => {
    expect(methodProvider([{ provider_id: "pp_a" }, { provider_id: "pp_b", canceled_at: "x" }])).toBe("pp_a")
    expect(methodProvider([{ provider_id: "pp_a", canceled_at: "x" }, { provider_id: "pp_b", canceled_at: "x" }])).toBe("pp_b")
    expect(methodProvider([])).toBeNull()
  })
})
