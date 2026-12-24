import type { AssignmentLite } from "../matching"
import { accountSummaries, accountsCsv, assignmentsCsv, customerAccounts, peopleForAccount, peopleOnAccount } from "../views"

const accounts = [
  { id: "acc_a", title: "Alpha", carrier: "UPS", nickname: null, reference: "1234", status: "active", notes: null },
  { id: "acc_b", title: "Bravo", carrier: "FedEx", nickname: "Night", reference: null, status: "active", notes: "=cmd" },
]

const row = (id: string, account_id: string, keys: Partial<AssignmentLite>, at: string): AssignmentLite => ({
  id, order_id: `order_${id}`, account_id, order_customer_id: null, customer_id: null, email_digest: null, phone_digest: null, address_digest: null, created_at: at, ...keys,
})

const rows = [
  row("1", "acc_a", { order_customer_id: "cus_1", customer_id: "cus_1" }, "2026-11-01T00:00:00.000Z"),
  row("2", "acc_a", { order_customer_id: "cus_1", customer_id: "cus_1" }, "2026-11-03T00:00:00.000Z"),
  row("3", "acc_b", { order_customer_id: "cus_1", customer_id: "cus_1" }, "2026-11-04T00:00:00.000Z"),
  row("4", "acc_a", { order_customer_id: "cus_guest", email_digest: "e2" }, "2026-11-02T00:00:00.000Z"),
]

describe("accountSummaries", () => {
  it("counts orders and distinct people per account", () => {
    const out = accountSummaries(accounts, rows, [])
    expect(out.find((a) => a.id === "acc_a")).toMatchObject({ order_count: 3, customer_count: 2 })
    expect(out.find((a) => a.id === "acc_b")).toMatchObject({ order_count: 1, customer_count: 1 })
  })
})

describe("customerAccounts", () => {
  it("lists every account a customer used, with first and last order and the mixed flag", () => {
    const view = customerAccounts("cus_1", accounts, rows, [])
    expect(view.mixed).toBe(true)
    expect(view.accounts).toEqual([
      expect.objectContaining({ account_id: "acc_a", title: "Alpha", carrier: "UPS", orders: 2, first_at: "2026-11-01T00:00:00.000Z", last_at: "2026-11-03T00:00:00.000Z" }),
      expect.objectContaining({ account_id: "acc_b", title: "Bravo", orders: 1 }),
    ])
  })

  it("is empty for a customer with no shipped orders", () => {
    expect(customerAccounts("cus_9", accounts, rows, [])).toMatchObject({ accounts: [], mixed: false })
  })
})

describe("peopleOnAccount (retire flow)", () => {
  it("lists the people whose current account is the one being retired", () => {
    const people = peopleOnAccount("acc_b", rows, [])
    expect(people).toHaveLength(1)
    expect(people[0]).toMatchObject({ customer_ids: ["cus_1"], mixed: true })
    const onA = peopleOnAccount("acc_a", rows, [])
    expect(onA.map((p) => p.customer_ids)).toEqual([["cus_1"], []])
  })

  it("drops a person once staff reassigned them elsewhere", () => {
    const re = [{ id: "r1", person_keys: ["customer:cus_1"], from_account_id: "acc_b", to_account_id: "acc_a", created_at: "2026-11-05T00:00:00.000Z" }]
    expect(peopleOnAccount("acc_b", rows, re)).toEqual([])
  })
})

describe("CSV exports", () => {
  it("never carries digests and guards formulas", () => {
    const csv = accountsCsv(accountSummaries(accounts, rows, []))
    expect(csv.split("\r\n")[0].replace(/"/g, "")).toBe("id,title,carrier,nickname,reference,status,orders,customers,notes")
    expect(csv).toContain("'=cmd")
    const full = rows.map((r) => ({ ...r, order_display_id: 7, match_basis: "history", match_reasons: "email", is_override: false, reason: null, source: "staff", assigned_by: "user_1", superseded_at: null }))
    const out = assignmentsCsv(full, accounts)
    expect(out).not.toMatch(/e2/)
    expect(out.split("\r\n")[0].replace(/"/g, "")).toBe("assigned_at,order_id,order_number,account_id,account_title,carrier,customer_id,order_customer_id,match_basis,match_reasons,override,reason,source,assigned_by,superseded_at")
    expect(out).toContain("Alpha")
  })
})

// Review finding 6: a customer moved onto an account that none of their orders used yet still belongs to it.
describe("peopleForAccount (account detail and retire flow)", () => {
  const only = [row("9", "acc_a", { order_customer_id: "cus_2", customer_id: "cus_2" }, "2026-11-01T00:00:00.000Z")]
  const moved = [{ id: "r2", person_keys: ["customer:cus_2"], from_account_id: "acc_a", to_account_id: "acc_b", created_at: "2026-11-02T00:00:00.000Z" }]
  it("includes people whose current account is this one even without an order on it", () => {
    const people = peopleForAccount("acc_b", only, moved)
    expect(people.map((p) => p.customer_ids)).toEqual([["cus_2"]])
    expect(peopleOnAccount("acc_b", only, moved)).toHaveLength(1)
    expect(accountSummaries(accounts, only, moved).find((a) => a.id === "acc_b")).toMatchObject({ order_count: 0, customer_count: 1 })
  })
  it("still lists people who used it before, with their history", () => {
    expect(peopleForAccount("acc_a", only, moved).map((p) => p.customer_ids)).toEqual([["cus_2"]])
  })
})

// Review finding 8: every account ever used for the customer is listed, from history and from the customer links.
describe("customerAccounts with history and links", () => {
  const current = [row("new", "acc_b", { order_id: "order_1", order_customer_id: "cus_3", customer_id: "cus_3" }, "2026-11-05T00:00:00.000Z")]
  const history = [
    row("old", "acc_a", { order_id: "order_1", order_customer_id: "cus_3", customer_id: "cus_3" }, "2026-11-01T00:00:00.000Z"),
    current[0],
  ]
  const more = [...accounts, { id: "acc_c", title: "Charlie", carrier: "USPS", nickname: null, reference: null, status: "paused", notes: null }]
  it("keeps an account the only order was moved away from, with dates from the history", () => {
    const view = customerAccounts("cus_3", more, current, [], { history, linked_ids: ["acc_a", "acc_b", "acc_c"] })
    const byId = Object.fromEntries(view.accounts.map((a) => [a.account_id, a]))
    expect(Object.keys(byId).sort()).toEqual(["acc_a", "acc_b", "acc_c"])
    expect(byId.acc_a).toMatchObject({ orders: 0, history_orders: 1, first_at: "2026-11-01T00:00:00.000Z", in_use: false, linked: true })
    expect(byId.acc_b).toMatchObject({ orders: 1, history_orders: 1, in_use: true })
    expect(byId.acc_c).toMatchObject({ orders: 0, history_orders: 0, first_at: null, linked: true, title: "Charlie" })
  })
})
