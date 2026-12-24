import { MedusaError } from "@medusajs/framework/utils"
import {
  assertPaidForFulfillment,
  CRYPTO_UNCAPTURED_FULFILLMENT_MESSAGE,
  assertPaidForFulfillmentId,
  DETACHED_FULFILLMENT_MESSAGE,
  DETACHED_SHIPMENT_MESSAGE,
  denyDetachedFulfillment,
  denyFulfillmentWorkflowRun,
  FULFILLMENT_WORKFLOW_IDS,
  IMPORTED_ORDER_FULFILLMENT_MESSAGE,
  isOrderPaid,
  NO_PAYMENT_FULFILLMENT_MESSAGE,
  orderPaymentBlock,
  requirePaidBeforeFulfillment,
  requirePaidBeforeShipment,
  UNCAPTURED_FULFILLMENT_MESSAGE,
  UNPAID_FULFILLMENT_MESSAGE,
} from "../lib/fulfillment-guard"

// The shared total comes from the order summary (raw SQL), not from the graph.
function pgReturning(total: unknown) {
  return { raw: async () => ({ rows: [{ total }] }) }
}

// A container whose query returns one order with the given payments.
function containerWith(payments: Array<Record<string, unknown>>, order: Record<string, unknown> = {}) {
  const row = {
    id: "order_1",
    display_id: 1,
    status: "pending",
    email: "a@example.test",
    created_at: "2026-10-01T00:00:00Z",
    custom_display_id: null,
    metadata: {},
    fulfillments: [],
    payment_collections: [{ id: "paycol_1", payments }],
    ...order,
  }
  return {
    resolve: (key: string) => {
      if (key === "__pg_connection__") {
        return pgReturning((order as { total?: unknown }).total)
      }
      if (key === "query") {
        return { graph: async () => ({ data: [row] }) }
      }
      if (key === "cashAppLedger") {
        return { listCashAppPayments: async () => [] }
      }
      throw new Error(`unexpected ${key}`)
    },
  } as never
}

const payment = (extra: Record<string, unknown> = {}) => ({
  id: "pay_1",
  provider_id: "pp_cashapp_default",
  amount: 54.98,
  currency_code: "usd",
  data: { reference: "RF-7K2Q" },
  captures: [],
  ...extra,
})

const cashApp = (extra: Record<string, unknown> = {}) => payment(extra)
const crypto = (extra: Record<string, unknown> = {}) => payment({ provider_id: "pp_crypto_default", ...extra })
const card = (extra: Record<string, unknown> = {}) => payment({ provider_id: "pp_octopay_native", ...extra })
const CAPTURED = { captured_at: "2026-10-01T01:00:00Z" }

describe("fulfillment guard", () => {
  it("blocks a Cash App order until its payment is captured", async () => {
    await expect(assertPaidForFulfillment(containerWith([cashApp()]), "order_1")).rejects.toThrow(
      UNPAID_FULFILLMENT_MESSAGE
    )
  })

  it("blocks a crypto order whose verified payment is not captured yet", async () => {
    await expect(assertPaidForFulfillment(containerWith([crypto()]), "order_1")).rejects.toThrow(
      CRYPTO_UNCAPTURED_FULFILLMENT_MESSAGE
    )
  })

  it("blocks a card order whose payment is not captured", async () => {
    await expect(assertPaidForFulfillment(containerWith([card()]), "order_1")).rejects.toThrow(
      UNCAPTURED_FULFILLMENT_MESSAGE
    )
  })

  it("blocks a partly captured payment (captured_at stays empty until the full amount)", async () => {
    await expect(
      assertPaidForFulfillment(containerWith([crypto({ captures: [{ id: "cap_1", amount: 10 }] })]), "order_1")
    ).rejects.toThrow(CRYPTO_UNCAPTURED_FULFILLMENT_MESSAGE)
  })

  it("allows fulfillment once every provider's payment is captured", async () => {
    for (const p of [cashApp(CAPTURED), crypto(CAPTURED), card(CAPTURED)]) {
      await expect(assertPaidForFulfillment(containerWith([p]), "order_1")).resolves.toBeUndefined()
    }
  })

  it("skips a canceled payment only when another payment is captured", async () => {
    await expect(
      assertPaidForFulfillment(
        containerWith([crypto({ canceled_at: "2026-10-01T00:30:00Z" }), cashApp(CAPTURED)]),
        "order_1"
      )
    ).resolves.toBeUndefined()
  })

  it("blocks an order whose only payment is canceled", async () => {
    await expect(
      assertPaidForFulfillment(containerWith([crypto({ canceled_at: "2026-10-01T00:30:00Z" })], { total: 54.98 }), "order_1")
    ).rejects.toThrow(NO_PAYMENT_FULFILLMENT_MESSAGE)
    // a canceled payment that was captured earlier still does not count
    await expect(
      assertPaidForFulfillment(
        containerWith([card({ ...CAPTURED, canceled_at: "2026-10-01T02:00:00Z" })], { total: 54.98 }),
        "order_1"
      )
    ).rejects.toThrow(NO_PAYMENT_FULFILLMENT_MESSAGE)
  })

  it("blocks an order with no payment, and one with only a zero-amount payment, unless its total is zero", async () => {
    await expect(assertPaidForFulfillment(containerWith([], { total: 54.98 }), "order_1")).rejects.toThrow(
      NO_PAYMENT_FULFILLMENT_MESSAGE
    )
    await expect(assertPaidForFulfillment(containerWith([], {}), "order_1")).rejects.toThrow(NO_PAYMENT_FULFILLMENT_MESSAGE)
    await expect(
      assertPaidForFulfillment(containerWith([crypto({ amount: 0 })], { total: 54.98 }), "order_1")
    ).rejects.toThrow(NO_PAYMENT_FULFILLMENT_MESSAGE)
    await expect(assertPaidForFulfillment(containerWith([], { total: 0 }), "order_1")).resolves.toBeUndefined()
    await expect(assertPaidForFulfillment(containerWith([crypto({ amount: 0 })], { total: 0 }), "order_1")).resolves.toBeUndefined()
  })

  it("still blocks a live uncaptured payment next to a captured one", () => {
    expect(
      orderPaymentBlock({ total: 20, payment_collections: [{ payments: [card(CAPTURED), cashApp()] }] })
    ).toBe(UNPAID_FULFILLMENT_MESSAGE)
  })

  it("isOrderPaid is the same rule", () => {
    expect(isOrderPaid({ total: 5, payment_collections: [] })).toBe(false)
    expect(isOrderPaid({ total: 5, payment_collections: [{ payments: [card(CAPTURED)] }] })).toBe(true)
    expect(isOrderPaid({ total: 0, payment_collections: [] })).toBe(true)
  })

  it("refuses an imported order as history, even with a captured payment", async () => {
    const imported = {
      custom_display_id: "1042",
      metadata: { legacy_order_id: "convex_1", legacy_order_number: "1042" },
    }
    await expect(assertPaidForFulfillment(containerWith([cashApp(CAPTURED)], imported), "order_1")).rejects.toThrow(
      IMPORTED_ORDER_FULFILLMENT_MESSAGE
    )
  })

  it("passes the refusal to next() as a NOT_ALLOWED error", async () => {
    const next = jest.fn()
    await requirePaidBeforeFulfillment(
      { scope: containerWith([crypto()]), params: { id: "order_1" } } as never,
      {} as never,
      next
    )
    expect(next).toHaveBeenCalledTimes(1)
    const error = next.mock.calls[0][0] as MedusaError
    expect(error).toBeInstanceOf(MedusaError)
    expect(error.type).toBe(MedusaError.Types.NOT_ALLOWED)
    expect(error.message).toBe(CRYPTO_UNCAPTURED_FULFILLMENT_MESSAGE)
  })
})

// Route guards that start from a fulfillment id, a detached create, or the workflow engine.
function linkContainer(links: Array<{ order_id: string | null }>, order: Record<string, unknown>) {
  return {
    resolve: (key: string) =>
      key === "__pg_connection__"
        ? pgReturning((order as { total?: unknown }).total)
        : {
      graph: async (args: { entity: string }) => ({
        data: args.entity === "order_fulfillment" ? links : [order],
      }),
    },
  } as never
}
const paidOrder = { id: "order_1", total: 20, payment_collections: [{ payments: [card(CAPTURED)] }] }
const unpaidOrder = { id: "order_1", total: 20, payment_collections: [{ payments: [cashApp()] }] }

describe("free-order total is the original total", () => {
  it("does not treat an order with a zero CURRENT total but a positive original total as free", async () => {
    // graph says 0 (items returned); the shared summary total says 54.98
    const container = containerWith([], { total: 54.98 })
    await expect(assertPaidForFulfillment(container, "order_1")).rejects.toThrow(NO_PAYMENT_FULFILLMENT_MESSAGE)
  })

  it("fails closed when the total cannot be read", async () => {
    const broken = {
      resolve: (key: string) =>
        key === "__pg_connection__"
          ? { raw: async () => { throw new Error("db down") } }
          : { graph: async () => ({ data: [{ id: "order_1", payment_collections: [] }] }) },
    } as never
    await expect(assertPaidForFulfillment(broken, "order_1")).rejects.toThrow(NO_PAYMENT_FULFILLMENT_MESSAGE)
  })

  it("packing and the guard select the same total expression", () => {
    const { PAID_CHECK_TOTAL_SQL } = jest.requireActual("../lib/fulfillment-guard")
    const { PACKABLE_ORDERS_SQL } = jest.requireActual("../../../lib/packing/load")
    expect(PAID_CHECK_TOTAL_SQL.indexOf("original_order_total")).toBeLessThan(PAID_CHECK_TOTAL_SQL.indexOf("current_order_total"))
    expect(PACKABLE_ORDERS_SQL).toContain(PAID_CHECK_TOTAL_SQL.replace("= ?", "= o.id"))
  })
})

describe("shipment by fulfillment id", () => {
  it("refuses a fulfillment whose order is not paid", async () => {
    await expect(assertPaidForFulfillmentId(linkContainer([{ order_id: "order_1" }], unpaidOrder), "ful_1")).rejects.toThrow(
      UNPAID_FULFILLMENT_MESSAGE
    )
  })

  it("refuses a fulfillment that belongs to no order", async () => {
    await expect(assertPaidForFulfillmentId(linkContainer([], paidOrder), "ful_1")).rejects.toThrow(DETACHED_SHIPMENT_MESSAGE)
  })

  it("allows a fulfillment of a paid order", async () => {
    await expect(assertPaidForFulfillmentId(linkContainer([{ order_id: "order_1" }], paidOrder), "ful_1")).resolves.toBeUndefined()
  })

  it("passes the refusal to next() from the middleware", async () => {
    const next = jest.fn()
    await requirePaidBeforeShipment(
      { scope: linkContainer([{ order_id: "order_1" }], unpaidOrder), params: { id: "ful_1" } } as never,
      {} as never,
      next
    )
    expect((next.mock.calls[0][0] as MedusaError).type).toBe(MedusaError.Types.NOT_ALLOWED)
  })
})

describe("detached create and workflow engine", () => {
  it("always refuses POST /admin/fulfillments", async () => {
    const next = jest.fn()
    await denyDetachedFulfillment({} as never, {} as never, next)
    expect((next.mock.calls[0][0] as MedusaError).message).toBe(DETACHED_FULFILLMENT_MESSAGE)
  })

  it("refuses every fulfillment workflow on the engine run route and lets others through", async () => {
    for (const id of FULFILLMENT_WORKFLOW_IDS) {
      const next = jest.fn()
      await denyFulfillmentWorkflowRun({ params: { workflow_id: id } } as never, {} as never, next)
      expect(next.mock.calls[0][0]).toBeInstanceOf(MedusaError)
    }
    const next = jest.fn()
    await denyFulfillmentWorkflowRun({ params: { workflow_id: "some-other-workflow" } } as never, {} as never, next)
    expect(next).toHaveBeenCalledWith()
  })
})
