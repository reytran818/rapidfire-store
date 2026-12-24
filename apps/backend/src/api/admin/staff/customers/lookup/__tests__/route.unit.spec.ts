import { GET } from "../route"
import { Modules } from "@medusajs/framework/utils"

const listAndCountCustomers = jest.fn()
const listAndCountOrders = jest.fn(async () => [[], 3])
const scope = { resolve: (key: string) => key === Modules.CUSTOMER ? { listAndCountCustomers } : { listAndCountOrders } }
async function call(query: Record<string, unknown>) {
  const json = jest.fn()
  const setHeader = jest.fn()
  await GET({ scope, query } as never, { json, setHeader } as never)
  expect(setHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store")
  return json.mock.calls[0][0]
}
beforeEach(() => jest.clearAllMocks())
it("returns separate guest and account candidates with counts and ambiguity across pages", async () => {
  listAndCountCustomers.mockResolvedValue([[{ id: "cus_guest", has_account: false }], 2])
  expect(await call({ q: "shopper@example.com", limit: "1" })).toMatchObject({ ambiguous: true, count: 2, next_offset: 1, candidates: [{ customer_id: "cus_guest", has_account: false, order_count: 3 }] })
  expect(listAndCountCustomers).toHaveBeenCalledWith({ email: { $ilike: "shopper@example.com" } }, expect.objectContaining({ take: 1, skip: 0, select: ["id", "has_account"] }))
  expect(listAndCountOrders).toHaveBeenCalledWith({ customer_id: "cus_guest", is_draft_order: false }, { select: ["id"], take: 1 })
})
it("matches every name token and pages without adopting any account", async () => {
  listAndCountCustomers.mockResolvedValue([[], 0])
  expect(await call({ q: "Example Shopper" })).toMatchObject({ ambiguous: false, candidates: [], next_offset: null })
  expect(listAndCountCustomers.mock.calls[0][0]).toEqual({ $and: [
    { $or: [{ first_name: { $ilike: "%Example%" } }, { last_name: { $ilike: "%Example%" } }] },
    { $or: [{ first_name: { $ilike: "%Shopper%" } }, { last_name: { $ilike: "%Shopper%" } }] },
  ] })
})
it.each([{}, { q: "a" }, { q: ["name", "other"] }, { q: "ok", limit: "999" }, { q: "ok", offset: "-1" }])("rejects an unbounded or invalid lookup %j", async (query) => {
  await expect(call(query)).rejects.toThrow()
  expect(listAndCountCustomers).not.toHaveBeenCalled()
})
it("looks up email underscores literally instead of treating them as wildcards", async () => {
  listAndCountCustomers.mockResolvedValue([[], 0])
  await call({ q: "order_desk@example.com" })
  expect(listAndCountCustomers).toHaveBeenCalledWith({ email: { $ilike: "order\\_desk@example.com" } }, expect.anything())
})

it("escapes wildcard-only names so they cannot enumerate all customers", async () => {
  listAndCountCustomers.mockResolvedValue([[], 0])
  await call({ q: "%_" })
  expect(listAndCountCustomers.mock.calls[0][0]).toEqual({ $and: [{ $or: [
    { first_name: { $ilike: "%\\%\\_%" } }, { last_name: { $ilike: "%\\%\\_%" } },
  ] }] })
})
