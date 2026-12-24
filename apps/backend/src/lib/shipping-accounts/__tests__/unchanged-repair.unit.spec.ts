import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

// Review shipping-accounts-5 finding 1: a retry of the SAME assignment (planAssignment says "unchanged") after a failed
// link write must still run the idempotent repair and report the real link state, never "ok" while repair is needed.

const assignRun = jest.fn()
const repairRun = jest.fn()

jest.mock("../../../workflows/shipping-accounts", () => ({
  assignShippingAccountWorkflow: () => ({ run: assignRun }),
  reassignShippingCustomerWorkflow: () => ({ run: jest.fn() }),
  repairShippingAccountLinksWorkflow: () => ({ run: repairRun }),
}))

import { assignOrder } from "../service"

const ORDER = { id: "order_1", display_id: 1042, email: "buyer.one@example.com", customer_id: "cus_1", created_at: "2026-12-01T00:00:00.000Z", customer: { id: "cus_1", has_account: true, phone: null }, shipping_address: null }
const ROW = { id: "shpasg_1", order_id: "order_1", order_display_id: 1042, account_id: "shpacc_1", customer_id: "cus_1", order_customer_id: "cus_1", match_basis: "new", match_reasons: null, is_override: false, reason: null, source: "staff", assigned_by: null, created_at: "2026-12-01T00:00:00.000Z", superseded_at: null, links_pending_at: "2026-12-01T00:00:01.000Z" }

function container() {
  const warn = jest.fn()
  const query = { graph: jest.fn(async () => ({ data: [ORDER] })) }
  const c = { resolve: (k: string) => (k === ContainerRegistrationKeys.QUERY ? query : k === ContainerRegistrationKeys.LOGGER ? { warn } : undefined) } as unknown as Parameters<typeof assignOrder>[0]
  return { c, warn }
}

describe("an unchanged assignment still repairs its links", () => {
  const realKey = process.env.SHIPPING_ACCOUNTS_MATCH_KEY
  beforeEach(() => {
    process.env.SHIPPING_ACCOUNTS_MATCH_KEY = "unit-test-key-0123456789-abcdefghij"
    assignRun.mockReset()
    repairRun.mockReset()
    assignRun.mockResolvedValue({ result: { assignment: ROW, unchanged: true, is_override: false } })
  })
  afterAll(() => {
    if (realKey === undefined) delete process.env.SHIPPING_ACCOUNTS_MATCH_KEY
    else process.env.SHIPPING_ACCOUNTS_MATCH_KEY = realKey
  })

  it("runs the repair for the order and reports ok when it succeeds", async () => {
    repairRun.mockResolvedValue({ result: { orders: 1, customers: 1, created: 2, dismissed: 0, cleared: 1 } })
    const { c } = container()
    const out = await assignOrder(c, { order_id: "order_1", account_id: "shpacc_1", actor: null })
    expect(out.unchanged).toBe(true)
    expect(repairRun).toHaveBeenCalledWith({ input: { scope: { order_ids: ["order_1"] } } })
    expect(out.links).toBe("ok")
  })

  it("reports needs_repair when the repair still fails", async () => {
    repairRun.mockRejectedValue(new Error("injected link failure"))
    const { c, warn } = container()
    const out = await assignOrder(c, { order_id: "order_1", account_id: "shpacc_1", actor: null })
    expect(out.unchanged).toBe(true)
    expect(repairRun).toHaveBeenCalledTimes(1)
    expect(out.links).toBe("needs_repair")
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^\[shipping-accounts\] SHIPPING LINKS NEED REPAIR order=order_1 code=/))
  })
})
