import { POST } from "../route"

const mockCore = jest.fn(async () => undefined)
jest.mock("@medusajs/medusa/api/admin/orders/[id]/fulfillments/[fulfillment_id]/shipments/route", () => ({
  POST: (...args: unknown[]) => (mockCore as (...a: unknown[]) => unknown)(...args),
}))

function scope(payments: Array<Record<string, unknown>>) {
  const order = { id: "order_1", total: 20, payment_collections: [{ payments }] }
  return {
    resolve: (key: string) =>
      key === "locking"
        ? { execute: async (_k: string, job: () => Promise<unknown>) => job() }
        : { graph: async () => ({ data: [order] }) },
  }
}

describe("POST /admin/orders/:id/fulfillments/:fulfillment_id/shipments", () => {
  beforeEach(() => mockCore.mockClear())

  it.each([
    ["pp_cashapp_default", /not been confirmed/],
    ["pp_crypto_default", /not been captured yet/],
    ["pp_octopay_native", /not been captured yet/],
  ])("does not ship an authorized %s payment", async (provider_id, message) => {
    const req = { scope: scope([{ provider_id, amount: 20, captured_at: null }]), params: { id: "order_1" } }
    await expect(POST(req as never, {} as never)).rejects.toThrow(message)
    expect(mockCore).not.toHaveBeenCalled()
  })

  it("ships when the payment is captured", async () => {
    const req = {
      scope: scope([{ provider_id: "pp_cashapp_default", amount: 20, captured_at: "2026-10-01T00:00:00Z" }]),
      params: { id: "order_1" },
    }
    await POST(req as never, {} as never)
    expect(mockCore).toHaveBeenCalledTimes(1)
  })
})
