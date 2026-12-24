import { decideAssignment, defaultPick, groupPeople, suggestFor, type AccountLite, type AssignmentLite, type ReassignmentLite } from "../matching"

const accounts: AccountLite[] = [
  { id: "acc_a", title: "A", status: "active" },
  { id: "acc_b", title: "B", status: "active" },
  { id: "acc_c", title: "C", status: "retired" },
  { id: "acc_d", title: "D", status: "paused" },
]

let n = 0
function row(account_id: string, keys: Partial<AssignmentLite>, at = `2026-11-0${++n}T10:00:00.000Z`): AssignmentLite {
  return { id: `as_${n}`, order_id: `order_${n}`, account_id, order_customer_id: null, customer_id: null, email_digest: null, phone_digest: null, address_digest: null, created_at: at, ...keys }
}

beforeEach(() => {
  n = 0
})

describe("suggestFor", () => {
  const none: ReassignmentLite[] = []

  it("matches a previous order by customer id", () => {
    const rows = [row("acc_a", { order_customer_id: "cus_1" })]
    const s = suggestFor({ customer_id: "cus_1" }, rows, none, accounts)
    expect(s.basis).toBe("history")
    expect(s.suggested_account_id).toBe("acc_a")
    expect(s.matches).toEqual([expect.objectContaining({ order_id: "order_1", reasons: ["customer"] })])
  })

  it.each([
    ["email", { email_digest: "e1" }],
    ["phone", { phone_digest: "p1" }],
    ["address", { address_digest: "a1" }],
  ])("matches a guest's previous order by %s", (reason, keys) => {
    const rows = [row("acc_b", keys as Partial<AssignmentLite>), row("acc_a", { email_digest: "other" })]
    const s = suggestFor(keys as never, rows, none, accounts)
    expect(s.suggested_account_id).toBe("acc_b")
    expect(s.matches).toHaveLength(1)
    expect(s.matches[0].reasons).toEqual([reason])
  })

  it("lists every key that matched", () => {
    const rows = [row("acc_a", { email_digest: "e1", phone_digest: "p1" })]
    expect(suggestFor({ email_digest: "e1", phone_digest: "p1" }, rows, none, accounts).matches[0].reasons).toEqual(["email", "phone"])
  })

  it("follows matches through other orders of the same person", () => {
    // Order 1 shares an email with this order; order 2 shares order 1's phone, so it is the same person.
    const rows = [row("acc_a", { email_digest: "e1", phone_digest: "p1" }), row("acc_a", { phone_digest: "p1" })]
    const s = suggestFor({ email_digest: "e1" }, rows, none, accounts)
    expect(Object.fromEntries(s.matches.map((m) => [m.order_id, m.reasons]))).toEqual({ order_1: ["email"], order_2: ["linked"] })
    // Newest first.
    expect(s.matches.map((m) => m.order_id)).toEqual(["order_2", "order_1"])
  })

  it("links a guest order to a registered customer's group", () => {
    const rows = [row("acc_a", { order_customer_id: "cus_guest", customer_id: "cus_reg", email_digest: "e1" })]
    expect(suggestFor({ customer_id: "cus_reg" }, rows, none, accounts).suggested_account_id).toBe("acc_a")
  })

  it("flags a customer with history on two accounts as mixed and shows both", () => {
    const rows = [row("acc_a", { email_digest: "e1" }), row("acc_b", { email_digest: "e1" }), row("acc_b", { email_digest: "e1" })]
    const s = suggestFor({ email_digest: "e1" }, rows, none, accounts)
    expect(s.mixed).toBe(true)
    expect(s.basis).toBe("mixed")
    expect(s.accounts.map((a) => a.account_id).sort()).toEqual(["acc_a", "acc_b"])
    expect(s.suggested_account_id).toBe("acc_b")
  })

  it("a reassignment after the history decides the account and clears mixed", () => {
    const rows = [row("acc_a", { email_digest: "e1" }), row("acc_b", { email_digest: "e1" })]
    const moves: ReassignmentLite[] = [{ id: "r1", person_keys: ["email:e1"], from_account_id: null, to_account_id: "acc_b", created_at: "2026-11-20T00:00:00.000Z" }]
    const s = suggestFor({ email_digest: "e1" }, rows, moves, accounts)
    expect(s.mixed).toBe(false)
    expect(s.basis).toBe("reassigned")
    expect(s.suggested_account_id).toBe("acc_b")
  })

  it("an order on another account after the reassignment makes the customer mixed again", () => {
    const rows = [row("acc_a", { email_digest: "e1" }, "2026-11-01T00:00:00.000Z"), row("acc_a", { email_digest: "e1" }, "2026-11-25T00:00:00.000Z")]
    const moves: ReassignmentLite[] = [{ id: "r1", person_keys: ["email:e1"], from_account_id: "acc_a", to_account_id: "acc_b", created_at: "2026-11-20T00:00:00.000Z" }]
    expect(suggestFor({ email_digest: "e1" }, rows, moves, accounts).mixed).toBe(true)
  })

  it("a new customer gets the active account with the fewest customers", () => {
    const rows = [row("acc_a", { email_digest: "x1" }), row("acc_a", { email_digest: "x2" }), row("acc_b", { email_digest: "x3" })]
    const s = suggestFor({ email_digest: "new" }, rows, none, accounts)
    expect(s.basis).toBe("new")
    expect(s.suggested_account_id).toBe("acc_b")
    expect(s.matches).toEqual([])
  })

  it("never suggests a paused or retired account as usable", () => {
    const rows = [row("acc_c", { email_digest: "e1" })]
    const s = suggestFor({ email_digest: "e1" }, rows, none, accounts)
    expect(s.suggested_account_id).toBe("acc_c")
    expect(s.suggested_usable).toBe(false)
  })

  it("ignores an order with no keys at all", () => {
    expect(suggestFor({}, [row("acc_a", {})], none, accounts).basis).toBe("new")
  })
})

describe("defaultPick", () => {
  it("picks the active account with the fewest customers, ties by title", () => {
    expect(defaultPick(accounts, { acc_a: 3, acc_b: 3 })).toBe("acc_a")
    expect(defaultPick(accounts, { acc_a: 3, acc_b: 1 })).toBe("acc_b")
    expect(defaultPick(accounts.filter((a) => a.status !== "active"), {})).toBeNull()
  })
})

describe("decideAssignment", () => {
  const base = suggestFor({ email_digest: "e1" }, [row("acc_a", { email_digest: "e1" })], [], accounts)

  it("accepts the suggested account with no reason", () => {
    expect(decideAssignment(base, accounts[0], "")).toEqual({ ok: true, is_override: false, reason: null })
  })

  it("needs a typed reason to use another account than the customer's", () => {
    expect(decideAssignment(base, accounts[1], "  ")).toMatchObject({ ok: false })
    expect(decideAssignment(base, accounts[1], "ok")).toMatchObject({ ok: false })
    expect(decideAssignment(base, accounts[1], "Account A is over its limit this week")).toEqual({ ok: true, is_override: true, reason: "Account A is over its limit this week" })
  })

  it("lets staff pick freely for a new customer", () => {
    const fresh = suggestFor({ email_digest: "z" }, [], [], accounts)
    expect(decideAssignment(fresh, accounts[1], "")).toEqual({ ok: true, is_override: false, reason: null })
  })

  it("refuses a paused or retired account", () => {
    expect(decideAssignment(base, accounts[2], "a long enough reason")).toMatchObject({ ok: false })
    expect(decideAssignment(base, accounts[3], "a long enough reason")).toMatchObject({ ok: false })
  })

  it("needs a reason when the customer's account is no longer usable", () => {
    const retired = suggestFor({ email_digest: "e1" }, [row("acc_c", { email_digest: "e1" })], [], accounts)
    expect(decideAssignment(retired, accounts[0], "")).toMatchObject({ ok: false })
    expect(decideAssignment(retired, accounts[0], "Account C was retired")).toMatchObject({ ok: true, is_override: true })
  })
})

describe("groupPeople", () => {
  it("groups orders of one person and lists the mixed ones", () => {
    const rows = [
      row("acc_a", { email_digest: "e1" }),
      row("acc_b", { email_digest: "e1", phone_digest: "p1" }),
      row("acc_a", { phone_digest: "p2" }),
      row("acc_a", { customer_id: "cus_9", order_customer_id: "cus_9" }),
    ]
    const people = groupPeople(rows, [])
    expect(people).toHaveLength(3)
    const mixed = people.filter((p) => p.mixed)
    expect(mixed).toHaveLength(1)
    expect(mixed[0].order_ids.sort()).toEqual(["order_1", "order_2"])
    expect(mixed[0].accounts.map((a) => a.account_id).sort()).toEqual(["acc_a", "acc_b"])
    expect(people.find((p) => p.customer_ids.includes("cus_9"))?.mixed).toBe(false)
  })

  it("a reassignment resolves a mixed person", () => {
    const rows = [row("acc_a", { email_digest: "e1" }), row("acc_b", { email_digest: "e1" })]
    const people = groupPeople(rows, [{ id: "r", person_keys: ["email:e1"], from_account_id: null, to_account_id: "acc_a", created_at: "2026-11-30T00:00:00.000Z" }])
    expect(people[0].mixed).toBe(false)
    expect(people[0].current_account_id).toBe("acc_a")
  })
})
