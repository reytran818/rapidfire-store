import type { AssignmentLite, ReassignmentLite } from "../matching"
import { forMatching, planAssignment, PlanRefusal, type PlanState } from "../plan"

// Review findings 5 and 7 (write-time half): the assignment decision is made from the state read inside the locked
// transaction, the order's own current account is the baseline when nothing else is known, and a backfill write never
// replaces an assignment that appeared after the plan was made.
const KEY = "v2.aaaaaaaaaaaa"
const accounts = [
  { id: "acc_a", title: "A", carrier: "UPS", status: "active" },
  { id: "acc_b", title: "B", carrier: "UPS", status: "active" },
  { id: "acc_r", title: "R", carrier: "UPS", status: "retired" },
]
type Row = AssignmentLite & { match_key_id: string | null; order_display_id: number | null; is_override: boolean }
const row = (id: string, account_id: string, keys: Partial<Row>, at = "2026-11-01T00:00:00.000Z"): Row => ({
  id, order_id: `order_${id}`, account_id, order_customer_id: null, customer_id: null, email_digest: null, phone_digest: null, address_digest: null,
  created_at: at, match_key_id: KEY, order_display_id: null, is_override: false, ...keys,
})
const facts = (over: Partial<Parameters<typeof planAssignment>[1]> = {}) => ({
  id: "order_new", display_id: 7, customer_id: "cus_1", has_account: true,
  keys: { customer_id: "cus_1", email_digest: "e1", phone_digest: null, address_digest: null, key_id: KEY }, ...over,
})
const state = (rows: Row[], reassignments: ReassignmentLite[] = []): PlanState => ({ accounts, rows, reassignments })

describe("planAssignment", () => {
  it("a new customer's first order is free; the stored row carries the key id", () => {
    const plan = planAssignment(state([]), facts(), { account_id: "acc_b", reason: null, actor: "user_1" })
    expect(plan.kind).toBe("write")
    if (plan.kind === "write") {
      expect(plan.row).toMatchObject({ account_id: "acc_b", is_override: false, match_key_id: KEY, email_digest: "e1" })
      expect(plan.previous_id).toBeNull()
    }
  })

  it("a second first-order for the same customer, planned after the first was written, needs a reason", () => {
    const first = row("1", "acc_a", { order_id: "order_first", order_customer_id: "cus_1", customer_id: "cus_1" })
    expect(() => planAssignment(state([first]), facts(), { account_id: "acc_b", reason: null, actor: null })).toThrow(/Type a reason/)
    const ok = planAssignment(state([first]), facts(), { account_id: "acc_a", reason: null, actor: null })
    expect(ok.kind).toBe("write")
  })

  it("changing the customer's ONLY order to another account needs a reason (the order's account is the baseline)", () => {
    const own = row("own", "acc_a", { order_id: "order_new", order_customer_id: "cus_1", customer_id: "cus_1" })
    expect(() => planAssignment(state([own]), facts(), { account_id: "acc_b", reason: null, actor: null })).toThrow(/Type a reason/)
    const plan = planAssignment(state([own]), facts(), { account_id: "acc_b", reason: "Customer asked for B", actor: null })
    expect(plan).toMatchObject({ kind: "write", previous_id: "own", row: { is_override: true, match_basis: "order" } })
    // Keeping it on A is unchanged, not a write.
    expect(planAssignment(state([own]), facts(), { account_id: "acc_a", reason: null, actor: null }).kind).toBe("unchanged")
  })

  it("the baseline never counts as earlier-order evidence", () => {
    const own = row("own", "acc_a", { order_id: "order_new", order_customer_id: "cus_1", customer_id: "cus_1" })
    const plan = planAssignment(state([own]), facts(), { account_id: "acc_b", reason: "Customer asked for B", actor: null })
    if (plan.kind !== "write") throw new Error("expected a write")
    expect(plan.row.matched_order_id).toBeNull()
    expect(plan.row.match_reasons).toBeNull()
  })

  it("a backfill write refuses an order that is already on another account at write time", () => {
    const own = row("own", "acc_a", { order_id: "order_new", order_customer_id: "cus_1", customer_id: "cus_1" })
    expect(() => planAssignment(state([own]), facts(), { account_id: "acc_b", reason: "Backfill from staff file", actor: null, source: "backfill" })).toThrow(PlanRefusal)
    expect(planAssignment(state([own]), facts(), { account_id: "acc_a", reason: null, actor: null, source: "backfill" }).kind).toBe("unchanged")
  })

  it("refuses a retired account and an unknown one", () => {
    expect(() => planAssignment(state([]), facts(), { account_id: "acc_r", reason: null, actor: null })).toThrow(/retired/)
    expect(() => planAssignment(state([]), facts(), { account_id: "acc_x", reason: null, actor: null })).toThrow(/not found/)
  })
})

describe("forMatching", () => {
  it("drops digests made with another key (or none) but keeps customer ids", () => {
    const stale = row("s", "acc_a", { match_key_id: null, email_digest: "e1", order_customer_id: "cus_9" })
    const [out] = forMatching([stale], KEY)
    expect(out.email_digest).toBeNull()
    expect(out.order_customer_id).toBe("cus_9")
    const plan = planAssignment(state([stale]), facts({ customer_id: "cus_2", keys: { customer_id: "cus_2", email_digest: "e1", phone_digest: null, address_digest: null, key_id: KEY } }), { account_id: "acc_b", reason: null, actor: null })
    expect(plan.kind === "write" && plan.row.match_basis).toBe("new")
  })
})

// The widget asks for a reason exactly when the server will (review finding 5, "apply the same rule to the widget").
describe("widget reason rule matches the server", () => {
  const { needsReason } = jest.requireActual("../../../admin/lib/shipping-accounts-api") as typeof import("../../../admin/lib/shipping-accounts-api")
  const { suggestionForOrder } = jest.requireActual("../plan") as typeof import("../plan")
  it("asks for a reason to move the customer's only order to another account", () => {
    const own = row("own", "acc_a", { order_id: "order_new", order_customer_id: "cus_1", customer_id: "cus_1" })
    const { suggestion } = suggestionForOrder(state([own]), facts())
    const view = { basis: suggestion.basis, usable: suggestion.suggested_usable, account: suggestion.suggested_account_id ? { id: suggestion.suggested_account_id } : null }
    expect(needsReason(view, "acc_b")).toBe(true)
    expect(needsReason(view, "acc_a")).toBe(false)
    expect(needsReason({ basis: "new", usable: true, account: { id: "acc_a" } }, "acc_b")).toBe(false)
  })
})
