// The other guards are tested on their own; this file is about the stock guard's place in the one validate hook body.
jest.mock("../delivery/guard", () => ({ assertDeliveryWindow: jest.fn(async () => undefined) }))
jest.mock("../inventory/cart-line-availability", () => ({ assertCartLinesStillSold: jest.fn(async () => undefined) }))
jest.mock("../loyalty/guard", () => ({ assertStoreCreditValid: jest.fn(async () => undefined) }))
jest.mock("../pricing-rules/guard", () => ({
  ...jest.requireActual("../pricing-rules/guard"),
  assertDealsAndFeesRules: jest.fn(async () => undefined),
}))

import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { createAgeVerification } from "../age-verification"
import { runCheckoutGuards } from "../checkout-validation"

const SECRET = "pool-guard-test-secret"
const line = (id: string, quantity: number) => ({
  id,
  quantity,
  product_title: "Blue Dream",
  variant: { manage_inventory: true, allow_backorder: false, inventory_items: [{ inventory_item_id: "pool", required_quantity: 1 }] },
})

function world(available: number, items = [line("a", 8), line("b", 12)], completedAt: Date | null = null) {
  const emitted: unknown[] = []
  const services: Record<string, unknown> = {
    [ContainerRegistrationKeys.LOGGER]: { warn: () => undefined },
    [Modules.EVENT_BUS]: { emit: async (e: unknown) => void emitted.push(e) },
    [ContainerRegistrationKeys.QUERY]: {
      graph: async ({ entity }: { entity: string }) => {
        if (entity === "cart") return { data: [{ id: "cart_1", sales_channel_id: "sc", completed_at: completedAt, items }] }
        if (entity === "sales_channel") return { data: [{ id: "sc", stock_locations: [{ id: "loc" }] }] }
        return { data: [{ inventory_item_id: "pool", location_id: "loc", stocked_quantity: available, reserved_quantity: 0 }] }
      },
    },
  }
  return { container: { resolve: (key: string) => services[key] } as never, emitted }
}

const cart = (sessions: unknown[]) => ({
  id: "cart_1",
  metadata: { age_verification: createAgeVerification("cart_1", new Date(), SECRET) },
  payment_collection: { payment_sessions: sessions as never },
})

describe("runCheckoutGuards: shared pool stock", () => {
  const saved = { ...process.env }
  beforeEach(() => {
    process.env = { ...saved, AGE_VERIFICATION_SECRET: SECRET }
  })
  afterAll(() => {
    process.env = saved
  })

  it("refuses 8 + 12 on a pool of 12 at completion while nothing is paid", async () => {
    await expect(runCheckoutGuards(cart([]), world(12).container)).rejects.toThrow(/Blue Dream.*lower a quantity or remove one/)
  })

  it("asks before the stock whether the cart was paid at the main store", async () => {
    const { container } = world(12)
    const bridge = { options: { role: "sub-brand" }, findRecord: async () => ({ id: "paid" }), records: async () => [] }
    const joined = { resolve: (key: string) => (key === "octocartBridge" ? bridge : (container as { resolve(key: string): unknown }).resolve(key)) } as never
    await expect(runCheckoutGuards(cart([]), joined)).rejects.toThrow("This cart was ordered already.")
  })

  it("passes when the pool holds the sum", async () => {
    await expect(runCheckoutGuards(cart([]), world(20).container)).resolves.toBeUndefined()
  })

  it("refuses a single line over the stock at completion while nothing is paid", async () => {
    await expect(runCheckoutGuards(cart([]), world(12, [line("a", 13)]).container)).rejects.toThrow(/Blue Dream.*more than we have/)
  })

  it.each([
    ["an authorized session", { provider_id: "pp_cashapp_default", status: "authorized" }],
    ["an OctoSwitch card session still pending at the hook", { provider_id: "pp_octopay_native", status: "pending" }],
    ["a crypto session holding a transaction", { provider_id: "pp_crypto_default", status: "pending", data: { tx: "0xabc" } }],
  ])("does not refuse a cart holding money (%s) even when the sizes add up to too much", async (_name, session) => {
    const w = world(12)
    await expect(runCheckoutGuards(cart([session]), w.container)).resolves.toBeUndefined()
    expect(w.emitted).toEqual([])
  })

  it("a paid cart whose single line exceeds the stock is not refused and raises the not-placed alert", async () => {
    const w = world(12, [line("a", 13)])
    await expect(runCheckoutGuards(cart([{ provider_id: "pp_cashapp_default", status: "authorized" }]), w.container)).resolves.toBeUndefined()
    expect(w.emitted).toHaveLength(1)
    expect((w.emitted[0] as { data: { kind: string } }).data.kind).toBe("paid_cart_stock_not_placed")
  })

  it("a replay of an already placed order is not read as a shortfall, paid or with no payment session", async () => {
    const placed = world(12, [line("a", 8), line("b", 12)], new Date())
    for (const sessions of [[], [{ provider_id: "pp_cashapp_default", status: "authorized" }]]) {
      await expect(runCheckoutGuards({ ...cart(sessions), completed_at: new Date() }, placed.container)).resolves.toBeUndefined()
      await expect(runCheckoutGuards(cart(sessions), placed.container)).resolves.toBeUndefined()
    }
    expect(placed.emitted).toEqual([])
  })
})
