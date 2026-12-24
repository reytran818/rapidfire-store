jest.mock("../../catalog-summary/availability", () => ({
  getWholeLineAvailability: jest.fn(),
}))
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { getWholeLineAvailability } from "../../catalog-summary/availability"
import { alsoBought, buyAgain } from "../service"
import { primeSnapshotMemory, resetSnapshotMemory } from "../snapshot-store"
import { isVariantInStock } from "../snapshot"
import { order, row, snapshotOf } from "./fixtures"

function harness() {
  const snapshot = snapshotOf([row("SOURCE"), row("PRODUCT")])
  primeSnapshotMemory(snapshot, Date.now())
  const state = { stock: 10, backorder: false, handle: "current-handle" as string | null, title: "Current title" as string | null, orders: [order("paid", { lines: ["PRODUCT"] })] }
  const graph = jest.fn(async ({ entity, filters }: { entity: string; filters: { id?: string[] }; fields?: string[] }) => {
    if (entity === "order") return { data: state.orders }
    return { data: (filters.id ?? []).map(id => entity === "product"
      ? { id, handle: state.handle, title: state.title, status: "published", sales_channels: [{ id: "sc_1" }], variants: [{ id: `${id}_v1` }] }
      : { id, manage_inventory: true, allow_backorder: state.backorder, calculated_price: { calculated_amount: 40 } }) }
  })
  jest.mocked(getWholeLineAvailability).mockImplementation(async (_query, { variant_ids }) =>
    Object.fromEntries(variant_ids.map(id => [id, { availability: state.stock }])) as never)
  const totals = new Map<string, unknown>()
  const raw = jest.fn(async () => ({ rows: state.orders.map(o => ({ order_id: o.id, total: totals.has(o.id) ? totals.get(o.id) : 100 })) }))
  const scope = { resolve: (key: string) => (key === ContainerRegistrationKeys.PG_CONNECTION ? { raw } : { graph }) as never }
  return { scope, state, graph, snapshot, totals, raw }
}

beforeEach(() => resetSnapshotMemory())

it.each([0, -1, null, undefined, Number.NaN, Infinity])("does not call a managed backorder stocked at availability %s", available => {
  expect(isVariantInStock({ manage_inventory: true, allow_backorder: true }, available)).toBe(false)
})

it("does not count completed collection flags or buyer-writable legacy metadata as paid popularity", () => {
  const unpaid = order("unpaid", { paid: false, legacyPaid: true, lines: ["A"] })
  unpaid.payment_collections = [{ status: "completed", payments: [{ provider_id: "pp_cashapp_default", amount: 40 }] }] as never
  const snap = snapshotOf([row("A")], [unpaid, { ...unpaid, id: "other", customer_id: "cus_other" }])
  expect(snap.paid_order_count).toBe(0)
  expect(snap.popularity).toEqual({})
})

it.each(["also-bought", "buy-again"])("%s excludes a zero-stock backorder after a stocked read", async rail => {
  const { scope, state } = harness()
  const read = () => rail === "also-bought" ? alsoBought(scope, "SOURCE", 1) : buyAgain(scope, "cus_test", 1)
  expect((await read()).items).toHaveLength(1)
  state.backorder = true
  state.stock = 0
  expect((await read()).items).toEqual([])
  state.stock = 1
  expect((await read()).items[0].in_stock).toBe(true)
})

it.each(["also-bought", "buy-again"])("%s overlays the current handle and title without changing the snapshot", async rail => {
  const { scope, state, graph, snapshot } = harness()
  const read = () => rail === "also-bought" ? alsoBought(scope, "SOURCE", 1) : buyAgain(scope, "cus_test", 1)
  expect((await read()).items[0]).toMatchObject({ handle: state.handle, title: state.title })
  state.handle = "renamed-product"
  state.title = "Renamed product"
  expect((await read()).items[0]).toMatchObject({ handle: state.handle, title: state.title })
  expect(graph.mock.calls.find(([args]) => args.entity === "product")?.[0]).toMatchObject({ fields: expect.arrayContaining(["handle", "title"]) })
  expect(snapshot.products.PRODUCT.handle).toBe("product")
})

it.each(["handle", "title"] as const)("does not restore a snapshot %s when current identity is unavailable", async field => {
  const { scope, state } = harness()
  expect((await alsoBought(scope, "SOURCE", 1)).items).toHaveLength(1)
  state[field] = null
  expect((await alsoBought(scope, "SOURCE", 1)).items).toEqual([])
})

it("does not turn unpaid Cash App orders or completed collection flags into purchase claims", async () => {
  const { scope, state, graph } = harness()
  const paid = order("paid", { lines: ["PRODUCT"], daysAgo: 10 })
  const unpaid = order("unpaid", { paid: false, status: "pending", lines: ["PRODUCT"], daysAgo: 1 })
  unpaid.payment_collections = [{ status: "completed", payments: [{ provider_id: "pp_cashapp_default", amount: 100, captured_at: null }] }] as never
  state.orders = [unpaid]
  expect(await buyAgain(scope, "cus_test", 2)).toMatchObject({ items: [], recent_orders: [], count: 0 })
  state.orders = [unpaid, paid]
  const result = await buyAgain(scope, "cus_test", 2)
  expect(result.items[0]).toMatchObject({ times_ordered: 1, last_ordered_at: paid.created_at })
  expect(result.recent_orders.map(o => o.order_id)).toEqual(["paid"])
  expect(graph.mock.calls.find(([args]) => args.entity === "order")?.[0]).toMatchObject({ fields: expect.arrayContaining([
    "payment_collections.payments.provider_id", "payment_collections.payments.amount", "payment_collections.payments.raw_amount", "payment_collections.payments.captured_at", "payment_collections.payments.canceled_at",
  ]) })
})

it("reads the shared original totals once and never mistakes a post-return zero or failed read for a free purchase", async () => {
  const { scope, state, totals, raw } = harness()
  const unpaid = { ...order("unpaid", { paid: false, lines: ["PRODUCT"] }), total: 0, payment_collections: [] }
  state.orders = [unpaid]
  expect((await buyAgain(scope, "cus_test", 1)).items).toEqual([])
  expect(raw).toHaveBeenCalledTimes(1)
  totals.set("unpaid", 0)
  expect((await buyAgain(scope, "cus_test", 1)).items).toHaveLength(1)
  raw.mockRejectedValueOnce(new Error("total unavailable"))
  expect((await buyAgain(scope, "cus_test", 1)).items).toEqual([])
})
