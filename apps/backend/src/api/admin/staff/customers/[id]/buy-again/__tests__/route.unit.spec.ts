import { GET } from "../route"
import { buyAgain } from "../../../../../../../lib/recommendations/service"
import { matchRoute } from "../../../../../../../lib/staff/route-policy"
import { roleCan } from "../../../../../../../lib/staff/roles"

jest.mock("../../../../../../../lib/recommendations/service", () => ({ buyAgain: jest.fn() }))

const customerLookup = (found: boolean) => ({
  resolve: () => ({ graph: jest.fn(async () => ({ data: found ? [{ id: "cus_1" }] : [] })) }),
})
const response = () => {
  const res = { json: jest.fn(), setHeader: jest.fn() }
  return res
}

describe("GET /admin/staff/customers/:id/buy-again", () => {
  beforeEach(() => (buyAgain as jest.Mock).mockReset())

  it("returns the shopper's buy-again cards with live stock for the given customer", async () => {
    const payload = {
      items: [{ id: "prod_1", title: "Flower", variant: { id: "var_1", in_stock: true, price: 35 } }],
      recent_orders: [{ order_id: "order_1", display_id: 12, placed_at: "2026-10-01T00:00:00.000Z", line_count: 2, available_count: 1 }],
      count: 1,
    }
    ;(buyAgain as jest.Mock).mockResolvedValue(payload)
    const res = response()
    await GET({ params: { id: "cus_1" }, query: { limit: "5" }, scope: customerLookup(true) } as never, res as never)
    expect(buyAgain).toHaveBeenCalledWith(expect.anything(), "cus_1", 5)
    expect(res.json).toHaveBeenCalledWith({ customer_id: "cus_1", ...payload })
    expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store")
  })

  it("never returns contact or address fields", async () => {
    ;(buyAgain as jest.Mock).mockResolvedValue({ items: [], recent_orders: [], count: 0 })
    const res = response()
    await GET({ params: { id: "cus_1" }, query: {}, scope: customerLookup(true) } as never, res as never)
    const text = JSON.stringify(res.json.mock.calls[0][0])
    expect(text).not.toMatch(/email|phone|address|first_name|last_name/)
  })

  it("is 404 for an unknown customer and never builds recommendations", async () => {
    await expect(GET({ params: { id: "cus_none" }, query: {}, scope: customerLookup(false) } as never, response() as never)).rejects.toThrow(/not found/i)
    expect(buyAgain).not.toHaveBeenCalled()
  })

  it("is 404 for a malformed id without a lookup", async () => {
    await expect(GET({ params: { id: "x y;" }, query: {}, scope: customerLookup(true) } as never, response() as never)).rejects.toThrow(/not found/i)
    expect(buyAgain).not.toHaveBeenCalled()
  })

  it("is readable with customers.view: support and fulfilment may call it, the integration key may not", () => {
    const match = matchRoute("GET", "/admin/staff/customers/cus_1/buy-again")
    expect(match.permission).toBe("customers.view")
    expect(roleCan("support", "customers.view")).toBe(true)
    expect(roleCan("fulfilment", "customers.view")).toBe(true)
    expect(roleCan("integration", "customers.view")).toBe(false)
  })
})
