jest.mock("@medusajs/medusa/core-flows", () => ({
  refreshCartItemsWorkflow: { hooks: { beforeRefreshingPaymentCollection: jest.fn() } },
  updateCartPromotionsWorkflow: { hooks: { setPromotionContext: jest.fn() } },
}))
// Other settle steps own separate amounts and are covered by their own suites.
jest.mock("../payment-pricing-step", () => ({ syncPaymentMethodPricing: jest.fn() }))
jest.mock("../../loyalty/cart-credit", () => ({ settleStoreCredit: jest.fn() }))

import { BigNumber, MathBN } from "@medusajs/framework/utils"
import { refreshCartItemsWorkflow } from "@medusajs/medusa/core-flows"
import "../../../workflows/hooks/cart-settle"
import { assertDealsAndFeesRules } from "../guard"
import { guardNewPaymentSession } from "../pre-money"
import { DEFAULT_DEALS_FEES_SETTINGS } from "../settings"

function world(amounts: unknown[] = Array.from({ length: 4 }, () => new BigNumber(MathBN.mult(125.02, 0.2)))) {
  const items = amounts.map((amount, i) => ({
    id: `item_${i}`, variant_id: `variant_${i}`, quantity: 1, unit_price: 125.02,
    adjustments: [{ id: `adj_${i}`, item_id: `item_${i}`, code: "FIRE20", promotion_id: "promo_fire20", is_tax_inclusive: false, amount }],
  }))
  const cart = {
    id: "cart_cap", completed_at: null, total: 400.06, item_total: 400.06, item_subtotal: 500.08,
    shipping_total: 0, items, credit_lines: [], shipping_methods: [],
    payment_collection: { amount: 400.06, payment_sessions: [{ provider_id: "pp_cashapp_default", status: "pending", amount: 400.06 }] },
  }
  const upsert = jest.fn(async (rows: Array<{ id: string; amount: number }>) => {
    for (const row of rows) Object.assign(items.flatMap((i) => i.adjustments).find((a) => a.id === row.id)!, row)
  })
  const remove = jest.fn(async (ids: string[]) => {
    for (const item of items) item.adjustments = item.adjustments.filter((a) => !ids.includes(a.id))
  })
  const warn = jest.fn()
  const services: Record<string, unknown> = {
    query: { graph: async ({ entity }: { entity: string }) => ({ data: entity === "payment_collection" ? [{ cart: { id: cart.id } }] : [cart] }) },
    deals: { getSettings: async () => DEFAULT_DEALS_FEES_SETTINGS },
    cart: { upsertLineItemAdjustments: upsert, deleteLineItemAdjustments: remove },
    logger: { warn },
  }
  const container = { resolve: (key: string) => services[key] } as never
  const refresh = () => (refreshCartItemsWorkflow.hooks.beforeRefreshingPaymentCollection as unknown as jest.Mock).mock.calls[0][0](
    { input: { cart_id: cart.id } }, { container }
  )
  const startPayment = async () => {
    const next = jest.fn()
    await guardNewPaymentSession({ scope: container, params: { id: "pc_cap" }, body: { provider_id: "pp_cashapp_default" } } as never, {} as never, next)
    return next.mock.calls[0][0]
  }
  return { cart, container, upsert, remove, warn, refresh, startPayment }
}

it("persists all four fractional adjustments through the refresh hook before payment and completion", async () => {
  const w = world()
  await w.refresh()
  expect(w.upsert).toHaveBeenCalledTimes(1)
  expect(w.upsert.mock.calls[0][0]).toHaveLength(4)
  expect(w.cart.items.flatMap((i) => i.adjustments).map((a) => a.amount)).toEqual([25, 25, 25, 25])
  expect(w.upsert.mock.calls[0][0]).toEqual(expect.arrayContaining([
    expect.objectContaining({ promotion_id: "promo_fire20", code: "FIRE20", is_tax_inclusive: false }),
  ]))
  w.cart.total = w.cart.item_total = w.cart.payment_collection.amount = w.cart.payment_collection.payment_sessions[0].amount = 400.08
  expect(await w.startPayment()).toBeUndefined()
  await expect(assertDealsAndFeesRules(w.container, w.cart, { phase: "completion" })).resolves.toBeUndefined()
  await w.refresh()
  expect(w.upsert).toHaveBeenCalledTimes(1)
})

it("refuses the fractional excess at payment start and unpaid completion if settlement was missed", async () => {
  const w = world()
  expect(await w.startPayment()).toMatchObject({ message: expect.stringContaining("maximum") })
  await expect(assertDealsAndFeesRules(w.container, w.cart, { phase: "completion" })).rejects.toThrow("maximum")
  w.cart.payment_collection.payment_sessions[0].status = "authorized"
  await expect(assertDealsAndFeesRules(w.container, w.cart, { phase: "completion" })).resolves.toBeUndefined()
  expect(w.warn).toHaveBeenCalledWith(expect.stringContaining("maximum"))
})

it("compares the exact aggregate even when the excess rounds to zero cents", async () => {
  const w = world(["25.001", { value: "25.001" }, { numeric: "25.001" }, new BigNumber("25.001")])
  expect(await w.startPayment()).toMatchObject({ message: expect.stringContaining("maximum") })
  await w.refresh()
  expect(w.cart.items.flatMap((i) => i.adjustments).map((a) => a.amount)).toEqual([25, 25, 25, 25])
})

it("leaves fractional adjustments alone when their exact aggregate is at the cap", async () => {
  const amounts = ["25.004", "25.004", "25.004", "24.988"]
  const w = world(amounts)
  await w.refresh()
  expect(w.upsert).not.toHaveBeenCalled()
  expect(w.remove).not.toHaveBeenCalled()
  expect(w.cart.items.flatMap((i) => i.adjustments).map((a) => a.amount)).toEqual(amounts)
  expect(await w.startPayment()).toBeUndefined()
})
