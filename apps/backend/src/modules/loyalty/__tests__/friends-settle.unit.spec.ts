import { settle } from "../lib/friends"
import { joinedCheck, observeOrder } from "../../../lib/friend-rewards/order"
import { suggestions } from "../../../lib/friend-rewards/rules"
import { makeOrder } from "../../../lib/loyalty/__tests__/fakes"

const terms = { ...suggestions, enabled: true, hold: 0 }

function earnedRow(state = "earned") {
  return { id: "claim", sender_id: "s", friend_id: "f", state, joined_at: new Date(1), order_id: "first", terms, notified: true }
}

// A small stand-in for the database: it answers the few statements settle makes and records the writes.
function harness(row = earnedRow()) {
  const updates: unknown[][] = []
  const adjusts: { delta_credit_cents: number; idempotency_key: string }[] = []
  const db = {
    execute: jest.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes("for update")) return [row]
      if (sql.includes("with f as")) return [{ settings: terms, epoch: new Date(0), spendable: true }]
      if (sql.includes("select count(*)")) return [{ total: 1, monthly: 1 }]
      if (sql.startsWith("update friend_reward set state = ?")) { updates.push(params); row.state = String(params[0]) }
      return []
    }),
  }
  const adjust = jest.fn(async (input: { delta_credit_cents: number; idempotency_key: string }) => {
    adjusts.push(input)
    return { entry: { delta_credit_cents: input.delta_credit_cents } }
  })
  const run = (order: object) => settle(db as never, adjust as never, row.id, async () => ({
    ...observeOrder({ ...makeOrder({ id: "first", customer_id: "buyer", items: 80, shipping: 0 }),
      cart: { id: "checkout", customer_id: "buyer", completed_at: new Date(), total: 80 }, ...order } as never, "buyer", false, null),
  }))
  return { run, updates, adjusts, row, db }
}

describe("an earned friend reward is taken back only for a proven reason", () => {
  it("keeps it when the order was edited upwards after payment", async () => {
    const h = harness()
    await h.run({ total: 120 })
    expect(h.adjusts).toHaveLength(0)
    expect(h.updates).toHaveLength(0)
    expect(h.row.state).toBe("earned")
  })

  it("keeps it when the cart total cannot be read", async () => {
    const h = harness()
    await h.run({ cart: { id: "checkout", customer_id: "buyer", completed_at: new Date(), total: null } })
    expect(h.adjusts).toHaveLength(0)
    expect(h.row.state).toBe("earned")
  })

  it("keeps it when the order total cannot be read", async () => {
    const h = harness()
    await h.run({ total: null })
    expect(h.adjusts).toHaveLength(0)
    expect(h.row.state).toBe("earned")
  })

  it("reverses once after a real full refund, also after an edit up or an unreadable total", async () => {
    for (const patch of [{}, { total: 120 }]) {
      const h = harness()
      await h.run({ ...patch, payment_collections: [{ status: "authorized", captured_amount: 80, refunded_amount: 80,
        payments: [{ captured_at: "2026-10-11T10:05:00Z", canceled_at: null, captures: [{ created_at: "2026-10-11T10:05:00Z" }] }] }] })
      expect(h.row.state).toBe("reversed")
      expect(h.adjusts.map(a => a.idempotency_key).sort()).toEqual(["friend:claim:friend:reversed", "friend:claim:sender:reversed"])
      await h.run({ total: 120 })
      expect(h.adjusts).toHaveLength(2)
    }
  })

  it("reverses when captured money falls below the original payable (money lost)", async () => {
    const h = harness()
    await h.run({ payment_collections: [{ status: "authorized", captured_amount: 60,
      payments: [{ captured_at: "2026-10-11T10:05:00Z", canceled_at: null, captures: [{ created_at: "2026-10-11T10:05:00Z" }] }] }] })
    expect(h.row.state).toBe("reversed")
    expect(h.updates[0][1]).toBe("unpaid")
  })

  it("still reverses for a cancellation", async () => {
    const h = harness()
    await h.run({ status: "canceled" })
    expect(h.row.state).toBe("reversed")
    expect(h.updates[0][1]).toBe("canceled")
  })
})

const cartOk = { id: "checkout", customer_id: "buyer", completed_at: new Date(), total: 80 }

describe("an earned reward survives every fact that was not read", () => {
  it.each([
    ["the cart object", { cart: undefined }],
    ["the cart's customer id", { cart: { ...cartOk, customer_id: undefined } }],
    ["the cart's completion time", { cart: { ...cartOk, completed_at: undefined } }],
    ["the order's customer id", { customer_id: undefined }],
    ["the customer relation", { customer: undefined }],
    ["has_account", { customer: {} }],
    ["has_account as null", { customer: { has_account: null } }],
    ["the currency", { currency_code: undefined }],
    ["the currency as null", { currency_code: null }],
    ["the items (no items, no subtotal)", { items: [], item_subtotal: undefined, discount_subtotal: undefined }],
  ])("keeps it when %s was not read", async (_name, patch) => {
    const h = harness()
    await h.run(patch)
    expect(h.adjusts).toHaveLength(0)
    expect(h.row.state).toBe("earned")
  })

  it("keeps it when the order time was not read", async () => {
    const facts = observeOrder({ ...makeOrder({ id: "first", customer_id: "buyer", items: 80, shipping: 0 }), cart: cartOk, created_at: undefined } as never, "buyer", false, null)
    joinedCheck(facts, new Date(1))
    expect(facts).toMatchObject({ eligible: false, unread: true })
  })
})

describe("an earned reward is taken back for every proven loss", () => {
  it.each([
    ["another customer's cart", { cart: { ...cartOk, customer_id: "other" } }],
    ["a guest cart", { cart: { ...cartOk, customer_id: null } }],
    ["a cart not completed", { cart: { ...cartOk, completed_at: null } }],
    ["another customer's order", { customer_id: "other" }],
    ["a guest order", { customer_id: null }],
    ["a guest account", { customer: { has_account: false } }],
    ["another currency", { currency_code: "eur" }],
    ["an imported order", { custom_display_id: "1234", metadata: { legacy_order_id: "x", legacy_order_number: "1234" } }],
  ])("reverses once for %s", async (_name, patch) => {
    const h = harness()
    await h.run(patch)
    expect(h.row.state).toBe("reversed")
    expect(h.updates[0][1]).toBe("ineligible")
    expect(h.adjusts).toHaveLength(2)
  })

  it("reverses when the items are read and fall below the minimum", async () => {
    const h = harness()
    await h.run({ items: [], item_subtotal: 20, discount_subtotal: 0 })
    expect(h.row.state).toBe("reversed")
    expect(h.updates[0][1]).toBe("below_minimum")
  })

  it("reverses for an order that is a different order than the claim's", async () => {
    const h = harness()
    h.row.order_id = "someone-else"
    await h.run({})
    expect(h.row.state).toBe("reversed")
  })

  it("reverses for an order placed before the claim joined", () => {
    const facts = observeOrder({ ...makeOrder({ id: "first", customer_id: "buyer", items: 80, shipping: 0 }), cart: cartOk } as never, "buyer", false, null)
    joinedCheck(facts, new Date("2030-01-01"))
    expect(facts).toMatchObject({ eligible: false })
    expect(facts.unread).toBeFalsy()
  })
})

it("does not touch a claim that is not yet earned: an unread fact still refuses it", async () => {
  const h = harness(earnedRow("pending"))
  await h.run({ currency_code: undefined })
  expect(h.db.execute.mock.calls.some(([sql]) => String(sql).includes("reason = 'ineligible'"))).toBe(true)
  expect(h.adjusts).toHaveLength(0)
})
