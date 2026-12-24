import { accountMemberCounts, groupPeople, suggestFor, type AssignmentLite, type ReassignmentLite } from "../matching"
import { accountSummaries } from "../views"

// One account-membership rule for the list and the default suggestion: a person belongs to an account when any of
// their orders shipped on it OR it is their current account (moved there, also with no order since).

const records = [
  { id: "acc_r", title: "Retired", carrier: "UPS", nickname: null, reference: null, status: "retired", notes: null },
  { id: "acc_a", title: "Alpha", carrier: "UPS", nickname: null, reference: null, status: "active", notes: null },
  { id: "acc_b", title: "Bravo", carrier: "UPS", nickname: null, reference: null, status: "active", notes: null },
]

const row = (id: string, account_id: string, keys: Partial<AssignmentLite>, at: string): AssignmentLite => ({
  id, order_id: `order_${id}`, account_id, order_customer_id: null, customer_id: null, email_digest: null, phone_digest: null, address_digest: null, created_at: at, ...keys,
})

const rows: AssignmentLite[] = [
  row("1", "acc_r", { order_customer_id: "cus_1", customer_id: "cus_1" }, "2026-11-01T00:00:00.000Z"),
  row("2", "acc_r", { order_customer_id: "cus_2", customer_id: "cus_2" }, "2026-11-02T00:00:00.000Z"),
  row("3", "acc_b", { order_customer_id: "cus_3", customer_id: "cus_3" }, "2026-11-03T00:00:00.000Z"),
]

// Both R customers were moved to A (retire flow) and have not ordered since.
const moves: ReassignmentLite[] = [
  { id: "re_1", person_keys: ["customer:cus_1"], from_account_id: "acc_r", to_account_id: "acc_a", created_at: "2026-11-10T00:00:00.000Z" },
  { id: "re_2", person_keys: ["customer:cus_2"], from_account_id: "acc_r", to_account_id: "acc_a", created_at: "2026-11-10T00:00:00.000Z" },
]

describe("account membership", () => {
  it("counts customers moved to an account with no new orders, in the list and in the default suggestion alike", () => {
    const list = accountSummaries(records, rows, moves)
    expect(list.find((a) => a.id === "acc_a")?.customer_count).toBe(2)
    expect(list.find((a) => a.id === "acc_b")?.customer_count).toBe(1)

    const counts = accountMemberCounts(groupPeople(rows, moves))
    expect(counts).toMatchObject({ acc_a: 2, acc_b: 1, acc_r: 2 })
    for (const a of list) expect(a.customer_count).toBe(counts[a.id] ?? 0)

    const s = suggestFor({ email_digest: "someone-new" }, rows, moves, records)
    expect(s.basis).toBe("new")
    expect(s.suggested_account_id).toBe("acc_b")
  })

  it("counts a person once per account even when it is both their history and their current account", () => {
    const own = [row("9", "acc_a", { order_customer_id: "cus_9", customer_id: "cus_9" }, "2026-11-01T00:00:00.000Z")]
    expect(accountMemberCounts(groupPeople(own, []))).toEqual({ acc_a: 1 })
  })
})
