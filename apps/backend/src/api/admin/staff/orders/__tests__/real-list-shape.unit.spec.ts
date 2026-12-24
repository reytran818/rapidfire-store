import { ContainerRegistrationKeys, createMedusaContainer } from "@medusajs/framework/utils"
import { ModuleDataFetcher } from "@medusajs/query"
import { GET } from "../route"
import { listRows } from "../../../../../lib/staff/order-views"
import { GET as DELIVERY_GET } from "../../../deliveries/orders/[id]/route"

// QA walk finding 1: `GET /admin/staff/orders?number=` always answered 500. The route runs Medusa's REAL
// getOrdersListWorkflow here (core-flows is not mocked). The fake remote query answers exactly as the installed query
// layer does: a plain array without pagination, `{ rows, metadata }` once `skip` (or `cursor`) is present, decided by
// the installed `ModuleDataFetcher.hasPagination`. The earlier tests mocked the workflow with `{ rows }` for every call.

jest.mock("../../../../../modules/cashapp-payment/lib/fulfillment-guard", () => ({
  ...jest.requireActual("../../../../../modules/cashapp-payment/lib/fulfillment-guard"),
  loadPaidCheckTotal: jest.fn(async () => 42),
}))
jest.mock("../../../../../lib/delivery/orders", () => ({
  orderDeliveryView: jest.fn(async () => null),
  orderDelivery: jest.fn(async () => null),
  orderDeliveryAttention: jest.fn(async () => null),
}))
jest.mock("../../../../../lib/inventory/settle", () => ({ dbOf: jest.fn() }))
jest.mock("../../../../../lib/staff/order-number", () => ({ findOrderIdsByNumber: jest.fn(async () => ["order_test"]) }))

const order = { id: "order_test", display_id: 208, custom_display_id: null, status: "pending", created_at: "2026-01-01", total: 42, currency_code: "usd", items: [], fulfillments: [], payment_collections: [] }
const fetcher = new ModuleDataFetcher({} as never) as unknown as { hasPagination(o: unknown): boolean }
const calls: Array<Record<string, unknown> | undefined> = []

function container() {
  const c = createMedusaContainer()
  const query = async (config: { variables?: Record<string, unknown> }) => {
    calls.push(config.variables)
    const { filters: _f, ...options } = config.variables ?? {}
    const data = [structuredClone(order)]
    return fetcher.hasPagination(options) ? { rows: data, metadata: { skip: options.skip, take: options.take, count: 1 } } : data
  }
  c.register(ContainerRegistrationKeys.REMOTE_QUERY, { resolve: () => query } as never)
  return c
}

async function call(handler: typeof GET, query: Record<string, string>, params: Record<string, string> = {}) {
  const json = jest.fn()
  await handler({ query, params, scope: container() } as never, { json } as never)
  return json.mock.calls[0][0]
}

beforeEach(() => {
  calls.length = 0
})

it("finds an order by number through the real list workflow", async () => {
  const body = await call(GET, { number: "208" })
  expect(body.orders).toHaveLength(1)
  expect(body.orders[0]).toMatchObject({ id: "order_test", number: "208", display_id: 208 })
  expect(body.orders[0]).not.toHaveProperty("items")
  expect(calls[0]).toMatchObject({ skip: 0, take: 5, filters: { id: ["order_test"], is_draft_order: false } })
})

it("lists a view page through the real list workflow", async () => {
  const body = await call(GET, { view: "open" })
  expect(body.orders.map((o: { id: string }) => o.id)).toEqual(["order_test"])
})

it("reads the delivery order status through the real list workflow", async () => {
  const body = await call(DELIVERY_GET as never, {}, { id: "order_test" })
  expect(body).toHaveProperty("fulfillment_status")
})

it("reads both list shapes and never crashes on another", () => {
  expect(listRows([1])).toEqual([1])
  expect(listRows({ rows: [2], metadata: {} })).toEqual([2])
  expect(listRows(undefined)).toEqual([])
  expect(listRows({})).toEqual([])
})
