import { GET } from "../route"
import { loadPackableOrders } from "../../../../../lib/packing/load"

jest.mock("../../../../../lib/inventory/settle", () => ({ dbOf: () => ({}) }))
jest.mock("../../../../../lib/packing/load", () => ({ loadPackableOrders: jest.fn() }))

const response = () => ({ json: jest.fn(), setHeader: jest.fn() })

describe("GET /admin/packing-list/orders", () => {
  beforeEach(() => {
    ;(loadPackableOrders as jest.Mock).mockReset()
  })

  it("passes the requested page to the query and returns the total count", async () => {
    ;(loadPackableOrders as jest.Mock).mockResolvedValue({
      orders: [{ id: "order_9", number: "9", placed_at: "2026-01-01T00:00:00.000Z", units_to_pack: 1, paid: true, provider_id: "pp_crypto_default" }],
      count: 640,
    })
    const res = response()
    await GET({ query: { limit: "25", offset: "600" }, scope: {} } as never, res as never)
    expect(loadPackableOrders).toHaveBeenCalledWith(expect.anything(), { limit: 25, offset: 600 })
    const body = res.json.mock.calls[0][0]
    expect(body.count).toBe(640)
    expect(body.limit).toBe(25)
    expect(body.offset).toBe(600)
    expect(body.orders[0]).toMatchObject({ id: "order_9", method: expect.any(String) })
    expect(body.orders[0].provider_id).toBeUndefined()
  })

  it("uses 50 by default and caps the page at 200", async () => {
    ;(loadPackableOrders as jest.Mock).mockResolvedValue({ orders: [], count: 0 })
    await GET({ query: { limit: "9999" }, scope: {} } as never, response() as never)
    expect(loadPackableOrders).toHaveBeenLastCalledWith(expect.anything(), { limit: 200, offset: 0 })
  })

  it("passes paid_only=true through, and only that exact value", async () => {
    ;(loadPackableOrders as jest.Mock).mockResolvedValue({ orders: [], count: 0 })
    await GET({ query: { paid_only: "true" }, scope: {} } as never, response() as never)
    expect(loadPackableOrders).toHaveBeenLastCalledWith(expect.anything(), { limit: 50, offset: 0, paidOnly: true })
    await GET({ query: { paid_only: "1" }, scope: {} } as never, response() as never)
    expect(loadPackableOrders).toHaveBeenLastCalledWith(expect.anything(), { limit: 50, offset: 0 })
  })
})
