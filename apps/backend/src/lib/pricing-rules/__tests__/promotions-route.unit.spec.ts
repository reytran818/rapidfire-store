import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

const run = jest.fn()
jest.mock("@medusajs/medusa/core-flows", () => ({ updateCartWorkflow: () => ({ run }) }))
jest.mock("@medusajs/medusa/api/store/carts/helpers", () => ({ refetchCart: async (id: string) => ({ id, refetched: true }) }))
jest.mock("@medusajs/medusa/api/store/carts/query-config", () => ({ defaultStoreCartFields: ["id", "total"] }))

import { settledCartPromotions } from "../promotions-route"

function call(method: string, body: unknown, cart: Record<string, unknown> | null = { id: "cart_1", completed_at: null, promotions: [{ code: "AUTO" }, { code: "TEN" }] }) {
  const scope = { resolve: (key: string) => (key === ContainerRegistrationKeys.QUERY ? { graph: async () => ({ data: cart ? [cart] : [] }) } : undefined) }
  const out: { status?: number; json?: unknown; error?: unknown } = {}
  const res = { status: (s: number) => ({ json: (j: unknown) => { out.status = s; out.json = j } }) }
  return settledCartPromotions({ method, body, params: { id: "cart_1" }, scope } as never, res as never, ((e: unknown) => { out.error = e }) as never).then(() => out)
}

beforeEach(() => run.mockClear())

describe("settledCartPromotions (replaces the core promotions route)", () => {
  it("POST adds the codes to the cart's own and goes through updateCartWorkflow, which settles the cart", async () => {
    const out = await call("POST", { promo_codes: ["FIRE20"] })
    expect(run).toHaveBeenCalledWith({ input: { id: "cart_1", promo_codes: ["AUTO", "TEN", "FIRE20"] } })
    expect(out.status).toBe(200)
    expect(out.json).toEqual({ cart: { id: "cart_1", refetched: true } })
  })
  it("DELETE removes only the named codes", async () => {
    await call("DELETE", { promo_codes: ["TEN"] })
    expect(run).toHaveBeenCalledWith({ input: { id: "cart_1", promo_codes: ["AUTO"] } })
  })
  it("refuses a completed cart, an unknown cart and a bad body without touching the cart", async () => {
    expect((await call("POST", { promo_codes: ["X"] }, { id: "cart_1", completed_at: new Date(), promotions: [] })).error).toBeTruthy()
    expect((await call("POST", { promo_codes: ["X"] }, null)).error).toBeTruthy()
    expect((await call("POST", { promo_codes: "X" })).error).toBeTruthy()
    expect(run).not.toHaveBeenCalled()
  })
})
