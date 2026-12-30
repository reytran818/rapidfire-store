import { GET } from "../../../api/admin/loyalty/friends/orders/[order_id]/route"
import { friendRefundWarning, reasonInWords } from "../../../admin/lib/friend-rewards-words"
import { suggestions } from "../rules"

const mockRemaining = jest.fn()
jest.mock("../../loyalty/order-load", () => ({ loadRewardsOrder: async () => ({ customer: { id: "cus_1" } }) }))
jest.mock("../order", () => ({ observeOrder: () => ({ remaining: mockRemaining() }) }))

function call(row: unknown) {
  const res = { setHeader: jest.fn(), json: jest.fn() }
  const execute = jest.fn(async () => (row ? [row] : []))
  const scope = { resolve: () => ({ friendTransaction: (work: Function) => work({ execute }) }) }
  return GET({ scope, params: { order_id: "order_1" } } as never, res as never).then(() => res.json.mock.calls[0][0])
}

describe("GET /admin/loyalty/friends/orders/:order_id (staff only)", () => {
  it("says nothing for an order that is not a friend's first order", async () => {
    expect(await call(null)).toEqual({ claim: null })
  })

  it("explains a refused claim with its reason code and nothing about the people", async () => {
    const body = await call({ state: "refused", reason: "monthly_limit", terms: suggestions })
    expect(body).toEqual({ claim: { state: "refused", reason: "monthly_limit" }, minimum_cents: suggestions.minimum, remaining_cents: null })
  })

  it("gives the minimum and what the order still counts for while the claim is live", async () => {
    mockRemaining.mockReturnValue(5600)
    const body = await call({ state: "pending", reason: null, terms: suggestions })
    expect(body).toMatchObject({ claim: { state: "pending" }, minimum_cents: 5000, remaining_cents: 5600 })
  })
})

describe("the refund form's friend warning", () => {
  const live = { claim: { state: "pending" }, minimum_cents: 5000, remaining_cents: 5600 }
  it("warns when the refund takes the order under the minimum", () => {
    expect(friendRefundWarning(live, 1000)).toContain("under the friend referral minimum of $50.00")
  })
  it("stays quiet when the order stays at or over it, when it is already under it, or for no refund", () => {
    expect(friendRefundWarning(live, 600)).toBeNull()
    expect(friendRefundWarning({ ...live, remaining_cents: 4000 }, 500)).toBeNull()
    expect(friendRefundWarning(live, 0)).toBeNull()
  })
  it("stays quiet for an order with no live claim or unknown figures", () => {
    expect(friendRefundWarning(null, 1000)).toBeNull()
    expect(friendRefundWarning({ claim: null }, 1000)).toBeNull()
    expect(friendRefundWarning({ ...live, claim: { state: "refused" } }, 1000)).toBeNull()
    expect(friendRefundWarning({ ...live, remaining_cents: null }, 1000)).toBeNull()
  })
})

describe("why a reward was refused, in plain sentences for staff", () => {
  it.each([
    ["monthly_limit", "limit"], ["lifetime_limit", "limit"], ["same_phone", "phone number"], ["same_address", "delivery address"], ["same_email", "email"],
  ])("%s", (code, word) => expect(reasonInWords(code)).toContain(word))
  it("falls back to the code in words for one it does not know", () => {
    expect(reasonInWords("something_new")).toBe("something new")
  })
})
